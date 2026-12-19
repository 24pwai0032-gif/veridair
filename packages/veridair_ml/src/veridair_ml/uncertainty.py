"""Conformal prediction intervals and sets (MAPIE v1).

The guarantee holds while new data looks like the conformalization data. Drift breaks it, so
coverage is always measured on later data and never assumed.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

import numpy as np
import pandas as pd
from mapie.classification import SplitConformalClassifier
from mapie.metrics.regression import regression_coverage_score, regression_mean_width_score
from mapie.regression import SplitConformalRegressor
from numpy.typing import ArrayLike

from .standards import Standard, categorize

Confidence = Literal["high", "medium", "low"]


def conformal_regressor(
    model: Any, x: pd.DataFrame, y: pd.Series, confidence: float = 0.9
) -> SplitConformalRegressor:
    """Wrap a fitted model, using rows that come after its training period."""
    return SplitConformalRegressor(model, confidence_level=confidence, prefit=True).conformalize(
        x, y
    )


def predict_interval(
    model: SplitConformalRegressor, x: pd.DataFrame, floor: float | None = 0.0
) -> pd.DataFrame:
    """Columns value, lo and hi. Concentrations can't be negative, so they are clipped at zero."""
    value, bounds = model.predict_interval(x)
    out = pd.DataFrame(
        {"value": value, "lo": bounds[:, 0, 0], "hi": bounds[:, 1, 0]}, index=x.index
    )
    return out if floor is None else out.clip(lower=floor)


def interval_quality(y: ArrayLike, intervals: pd.DataFrame) -> dict[str, float]:
    bounds = intervals[["lo", "hi"]].to_numpy()[:, :, None]
    return {
        "coverage": float(regression_coverage_score(np.asarray(y, dtype=float), bounds)[0]),
        "mean_width": float(regression_mean_width_score(bounds)[0]),
    }


@dataclass(frozen=True)
class ConformalSets:
    """Category sets from a fitted classifier."""

    model: SplitConformalClassifier
    labels: list[str]

    @classmethod
    def fit(
        cls, model: Any, x: pd.DataFrame, y: pd.Series, confidence: float = 0.9
    ) -> ConformalSets:
        wrapped = SplitConformalClassifier(
            model, confidence_level=confidence, prefit=True, random_state=42
        )
        return cls(wrapped.conformalize(x, y.astype(str)), [str(c) for c in model.classes_])

    def predict(self, x: pd.DataFrame) -> pd.DataFrame:
        """One boolean column per label. An empty set falls back to the predicted label."""
        predicted, sets = self.model.predict_set(x)
        member = np.asarray(sets[:, :, 0], dtype=bool).copy()
        empty = ~member.any(axis=1)
        member[empty] = np.asarray(predicted)[empty, None] == np.array(self.labels)
        return pd.DataFrame(member, index=x.index, columns=self.labels)

    @staticmethod
    def quality(y: pd.Series, sets: pd.DataFrame) -> dict[str, float]:
        actual = np.asarray(y, dtype=object)[:, None] == np.array(sets.columns, dtype=object)
        return {
            "coverage": float((sets.to_numpy() & actual).any(axis=1).mean()),
            "mean_set_size": float(sets.sum(axis=1).mean()),
        }


def confidence_label(set_size: int) -> Confidence:
    return "high" if set_size <= 1 else "medium" if set_size == 2 else "low"


def possible_categories(
    lo: ArrayLike, hi: ArrayLike, standard: Standard, pollutant: str
) -> list[list[str]]:
    """Every category a concentration interval touches, cleanest first."""
    codes = standard.category_codes
    low = categorize(np.maximum(np.asarray(lo, dtype=float), 0), standard, pollutant)["category"]
    high = categorize(np.asarray(hi, dtype=float), standard, pollutant)["category"]
    return [
        codes[a : b + 1] if a >= 0 and b >= 0 else []
        for a, b in zip(low.cat.codes, high.cat.codes, strict=True)
    ]
