"""Air-quality category classifier: the graded I26 core (SPEC section 7.2).

Splits are chronological, tuning never sees the test period, and every step that learns from data
(imputer, scaler, tertile edges) is fitted on training rows only.
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from itertools import product
from typing import Any, Final

import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.impute import SimpleImputer
from sklearn.model_selection import TimeSeriesSplit
from sklearn.neighbors import KNeighborsClassifier
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from .evaluate import ClassificationReport, classification_report
from .standards import categorize, convert, load_standard, map_categories

SEED: Final = 42
LABELS: Final = ["low", "medium", "high"]
K_GRID: Final = tuple(range(3, 52, 2))


# --- target bands ---------------------------------------------------------------------------


def bands_from_standard(values: pd.Series, pollutant: str, unit: str) -> pd.Series:
    """Hourly concentrations -> EPA categories -> low / medium / high.

    Only pollutants with a 1-hour standard can be banded hour by hour.
    """
    epa = load_standard("us_epa_2024")
    bands = epa.pollutants.get(pollutant)
    if bands is None or bands.averaging != "1h":
        raise ValueError(f"EPA has no 1-hour bands for {pollutant}; use tertiles")
    converted = pd.Series(convert(values, pollutant, unit, bands.unit), index=values.index)
    categories = categorize(converted, epa, pollutant)["category"]
    return map_categories(categories, load_standard("course_3band"), epa.code)


def epa_bands(no2_ug_m3: pd.Series) -> pd.Series:
    """Hourly NO2 in µg/m³ -> low / medium / high."""
    return bands_from_standard(no2_ug_m3, "no2", "ug/m3")


@dataclass(frozen=True)
class TertileBands:
    """Data-driven bands. The edges come from the training period only."""

    lower: float
    upper: float

    @classmethod
    def fit(cls, train_values: pd.Series) -> TertileBands:
        lower, upper = np.nanquantile(train_values, [1 / 3, 2 / 3])
        return cls(float(lower), float(upper))

    def transform(self, values: pd.Series) -> pd.Series:
        edges = [-np.inf, self.lower, self.upper, np.inf]
        return pd.cut(values, edges, labels=LABELS)


# --- chronological split --------------------------------------------------------------------


@dataclass(frozen=True)
class Split:
    train: pd.DatetimeIndex
    val: pd.DatetimeIndex
    test: pd.DatetimeIndex

    def __post_init__(self) -> None:
        if not (len(self.train) and len(self.val) and len(self.test)):
            raise ValueError("Every part of the split needs rows")
        if not (self.train.max() < self.val.min() and self.val.max() < self.test.min()):
            raise ValueError("The split is not chronological")

    @property
    def train_val(self) -> pd.DatetimeIndex:
        return pd.DatetimeIndex(self.train.append(self.val))


def chronological_split(index: pd.DatetimeIndex, val_start: str, test_start: str) -> Split:
    index = index.sort_values()
    val, test = pd.Timestamp(val_start), pd.Timestamp(test_start)
    return Split(index[index < val], index[(index >= val) & (index < test)], index[index >= test])


def usable_rows(features: pd.DataFrame, target: pd.Series, required: Sequence[str]) -> pd.Series:
    """Rows with a measured label and every current signal. Lags may still be missing."""
    return target.notna() & features[list(required)].notna().all(axis=1)


# --- models ---------------------------------------------------------------------------------


def knn_pipeline(k: int, weights: str = "uniform", p: int = 2, *, scale: bool = True) -> Pipeline:
    steps: list[tuple[str, Any]] = [("impute", SimpleImputer(strategy="median"))]
    if scale:
        steps.append(("scale", StandardScaler()))
    steps.append(("knn", KNeighborsClassifier(n_neighbors=k, weights=weights, p=p)))
    return Pipeline(steps).set_output(transform="pandas")


def lgbm_classifier(n_estimators: int = 300, **params: Any) -> lgb.LGBMClassifier:
    defaults: dict[str, Any] = {
        "learning_rate": 0.05,
        "num_leaves": 31,
        "min_child_samples": 30,
        "subsample": 0.8,
        "subsample_freq": 1,
        "colsample_bytree": 0.8,
    }
    return lgb.LGBMClassifier(
        n_estimators=n_estimators,
        class_weight="balanced",
        random_state=SEED,
        n_jobs=2,
        deterministic=True,
        force_row_wise=True,
        verbose=-1,
        **(defaults | params),
    )


def tune_knn(
    x_train: pd.DataFrame,
    y_train: pd.Series,
    x_val: pd.DataFrame,
    y_val: pd.Series,
    *,
    k_grid: Sequence[int] = K_GRID,
    scale: bool = True,
) -> pd.DataFrame:
    """Validation macro-F1 for each (k, weights, p), best first. Ties go to the smaller k."""
    actual = y_val.astype(str).to_numpy()
    rows = []
    for weights, p in product(("uniform", "distance"), (1, 2)):
        model = knn_pipeline(k_grid[0], weights, p, scale=scale).fit(x_train, y_train.astype(str))
        prepared = model[:-1].transform(x_val)
        for k in k_grid:
            # k-NN stores the training rows, so changing k needs no refit.
            knn = model.named_steps["knn"].set_params(n_neighbors=k)
            score = classification_report(actual, knn.predict(prepared), LABELS).macro_f1
            rows.append({"k": k, "weights": weights, "p": p, "macro_f1": score})
    table = pd.DataFrame(rows)
    return table.sort_values(["macro_f1", "k"], ascending=[False, True], ignore_index=True)


def tune_lgbm_rounds(
    x_train: pd.DataFrame,
    y_train: pd.Series,
    x_val: pd.DataFrame,
    y_val: pd.Series,
    rounds: Sequence[int] = (50, 100, 200, 300, 500),
) -> pd.DataFrame:
    model = lgbm_classifier(max(rounds)).fit(x_train, y_train.astype(str))
    actual = y_val.astype(str).to_numpy()
    scores = [
        classification_report(actual, model.predict(x_val, num_iteration=n), LABELS).macro_f1
        for n in rounds
    ]
    table = pd.DataFrame({"n_estimators": rounds, "macro_f1": scores})
    return table.sort_values("macro_f1", ascending=False, ignore_index=True)


def fit_and_report(
    model: Any, x: pd.DataFrame, y: pd.Series, fit_on: pd.DatetimeIndex, test_on: pd.DatetimeIndex
) -> tuple[ClassificationReport, pd.Series]:
    if fit_on.max() >= test_on.min():
        raise ValueError("Training rows must come before the evaluation rows")
    model.fit(x.loc[fit_on], y.loc[fit_on].astype(str))
    predicted = pd.Series(np.asarray(model.predict(x.loc[test_on])), index=test_on)
    return classification_report(y.loc[test_on].astype(str), predicted, LABELS), predicted


def majority_baseline(y: pd.Series, fit_on: pd.DatetimeIndex, test_on: pd.DatetimeIndex) -> Any:
    """Always predict the most common training class: the score a useful model has to beat."""
    top = y.loc[fit_on].astype(str).mode().iloc[0]
    return classification_report(y.loc[test_on].astype(str), np.full(len(test_on), top), LABELS)


def cross_validate(
    model_factory: Any, x: pd.DataFrame, y: pd.Series, n_splits: int = 5
) -> pd.DataFrame:
    """Expanding-window cross-validation inside one period."""
    rows = []
    for fold, (fit, held_out) in enumerate(TimeSeriesSplit(n_splits).split(x), start=1):
        report, _ = fit_and_report(model_factory(), x, y, x.index[fit], x.index[held_out])
        rows.append({"fold": fold, "n_train": len(fit), "macro_f1": report.macro_f1})
    return pd.DataFrame(rows)


def month_windows(
    index: pd.DatetimeIndex, first_month: str
) -> Iterator[tuple[pd.Period, pd.DatetimeIndex, pd.DatetimeIndex]]:
    """Yield (month, all rows before it, rows in it) from ``first_month`` onwards."""
    months = index.to_period("M")
    for month in months.unique().sort_values():
        if month >= pd.Period(first_month, "M"):
            yield month, index[months < month], index[months == month]


def compare_retraining(
    model_factory: Any, x: pd.DataFrame, y: pd.Series, first_month: str
) -> tuple[pd.DataFrame, dict[str, ClassificationReport]]:
    """Score each month with a model frozen at ``first_month`` and one retrained every month."""
    rows: list[dict[str, Any]] = []
    pooled: dict[str, list[pd.Series]] = {"frozen": [], "retrained": []}
    frozen: Any = None
    for month, past, current in month_windows(pd.DatetimeIndex(x.index), first_month):
        retrained = model_factory().fit(x.loc[past], y.loc[past].astype(str))
        frozen = frozen or retrained
        actual = y.loc[current].astype(str)
        row: dict[str, Any] = {"month": str(month), "n": len(current)}
        for name, model in (("frozen", frozen), ("retrained", retrained)):
            predicted = pd.Series(np.asarray(model.predict(x.loc[current])), index=current)
            pooled[name].append(predicted)
            row[name] = classification_report(actual, predicted, LABELS).macro_f1
        rows.append(row)
    overall = {}
    for name, parts in pooled.items():
        predicted = pd.concat(parts)
        overall[name] = classification_report(y.loc[predicted.index].astype(str), predicted, LABELS)
    return pd.DataFrame(rows), overall
