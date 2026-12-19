"""Calibrate a low-cost sensor against a co-located reference (SPEC section 7.3)."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Final

import lightgbm as lgb
import numpy as np
import pandas as pd
from pydantic import BaseModel
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import LinearRegression, Ridge
from sklearn.pipeline import Pipeline, make_pipeline
from sklearn.preprocessing import StandardScaler

from .classify import SEED
from .evaluate import regression_metrics
from .explain import shap_importance
from .features import build_features
from .standards import check_targets
from .standards.targets import TargetResult
from .tracking import data_hash
from .uncertainty import conformal_regressor, interval_quality, predict_interval

MIN_HOURS: Final = 24 * 28
BASELINE: Final = "Linear, sensor signal only"

Progress = Callable[[str, float], None]


def _linear() -> Pipeline:
    return make_pipeline(StandardScaler(), Ridge(1.0))


def _forest() -> RandomForestRegressor:
    return RandomForestRegressor(
        150, min_samples_leaf=5, max_features=0.5, n_jobs=2, random_state=SEED
    )


def _boosted() -> lgb.LGBMRegressor:
    return lgb.LGBMRegressor(
        n_estimators=300,
        learning_rate=0.05,
        num_leaves=15,
        min_child_samples=30,
        subsample=0.8,
        subsample_freq=1,
        colsample_bytree=0.8,
        random_state=SEED,
        n_jobs=2,
        deterministic=True,
        force_row_wise=True,
        verbose=-1,
    )


CANDIDATES: Final[dict[str, Callable[[], Any]]] = {
    "Linear": _linear,
    "Random forest": _forest,
    "LightGBM": _boosted,
}


class NotEnoughDataError(ValueError):
    """Too few hours where both the sensor and the reference reported."""


@dataclass(frozen=True)
class CalibrationConfig:
    """What to calibrate and how to divide the time range.

    ``starts`` fixes the first day of validation, conformalization and test. Without it, the range
    is divided in time order by ``shares``.
    """

    pollutant: str
    unit: str
    primary: str
    signals: Sequence[str]
    weather: Sequence[str] = ()
    confidence: float = 0.9
    starts: tuple[str, str, str] | None = None
    shares: tuple[float, float, float] = (0.55, 0.70, 0.85)
    candidates: Sequence[str] = tuple(CANDIDATES)


class ModelCard(BaseModel):
    algorithm: str
    pollutant: str
    unit: str
    features: list[str]
    windows: dict[str, tuple[datetime, datetime]]
    hours: dict[str, int]
    validation_rmse: dict[str, float]
    metrics: dict[str, float]  # chosen model on the test period
    baseline_metrics: dict[str, float]  # one-signal linear fit on the same period
    uncertainty: dict[str, float]
    epa_targets: TargetResult | None
    top_features: dict[str, float]
    data_hash: str
    created_at: datetime


@dataclass
class CalibrationResult:
    card: ModelCard
    model: Any  # SplitConformalRegressor around the chosen estimator
    config: CalibrationConfig
    test: pd.DataFrame = field(repr=False)  # reference, value, lo, hi, baseline

    def predict(self, sensor_df: pd.DataFrame) -> pd.DataFrame:
        return apply_calibration(self.model, self.config, sensor_df)


def apply_calibration(
    model: Any, config: CalibrationConfig, sensor_df: pd.DataFrame
) -> pd.DataFrame:
    """Calibrate every hour that has all its inputs; other hours come back missing."""
    x = calibration_features(sensor_df, config)
    complete = x[x.notna().all(axis=1)]
    if complete.empty:
        return pd.DataFrame(np.nan, index=x.index, columns=["value", "lo", "hi"])
    return predict_interval(model, complete).reindex(x.index)


def calibration_features(sensor_df: pd.DataFrame, config: CalibrationConfig) -> pd.DataFrame:
    """Current signals, weather and time only, so one reading can be corrected on its own."""
    return build_features(sensor_df, config.signals, config.weather, lags=(), rolling=None)


def _divide(index: pd.DatetimeIndex, config: CalibrationConfig) -> dict[str, pd.DatetimeIndex]:
    if config.starts:
        cuts = [pd.Timestamp(start, tz=index.tz) for start in config.starts]
    else:
        cuts = [index[int(len(index) * share)] for share in config.shares]
    edges = [index[0], *cuts, index[-1] + pd.Timedelta(hours=1)]
    names = ("train", "validation", "conformalization", "test")
    parts = {
        name: index[(index >= start) & (index < end)]
        for name, start, end in zip(names, edges[:-1], edges[1:], strict=True)
    }
    if short := [name for name, part in parts.items() if len(part) < 48]:
        raise NotEnoughDataError(f"Fewer than 48 paired hours for: {', '.join(short)}")
    return parts


def fit_calibration(
    sensor_df: pd.DataFrame,
    reference: pd.Series,
    config: CalibrationConfig,
    progress: Progress = lambda stage, share: None,
) -> CalibrationResult:
    """Choose a model on validation, fit it, add intervals, then score it once on later data."""
    progress("Prepare", 0.05)
    x_all = calibration_features(sensor_df, config)
    paired = x_all.notna().all(axis=1) & reference.reindex(x_all.index).notna()
    x, y = x_all[paired], reference.reindex(x_all.index)[paired]
    if len(x) < MIN_HOURS:
        raise NotEnoughDataError(
            f"Calibration needs at least {MIN_HOURS} hours with both sensors reporting; "
            f"found {len(x)}"
        )
    parts = _divide(pd.DatetimeIndex(x.index), config)
    train, validation = parts["train"], parts["validation"]
    fit_rows = train.append(validation)

    scores: dict[str, float] = {}
    for i, name in enumerate(config.candidates):
        progress("Train", 0.15 + 0.4 * i / len(config.candidates))
        model = CANDIDATES[name]().fit(x.loc[train], y.loc[train])
        scores[name] = regression_metrics(y.loc[validation], model.predict(x.loc[validation]))[
            "rmse"
        ]
    algorithm = min(scores, key=lambda name: scores[name])

    progress("Validate", 0.6)
    chosen = CANDIDATES[algorithm]().fit(x.loc[fit_rows], y.loc[fit_rows])
    signal = [config.primary]
    baseline = LinearRegression().fit(x.loc[fit_rows, signal], y.loc[fit_rows])

    progress("Conformalize", 0.75)
    held_out = parts["conformalization"]
    wrapped = conformal_regressor(chosen, x.loc[held_out], y.loc[held_out], config.confidence)

    progress("Score", 0.85)
    test = parts["test"]
    scored = predict_interval(wrapped, x.loc[test])
    scored.insert(0, "reference", y.loc[test])
    scored["baseline"] = np.clip(baseline.predict(x.loc[test, signal]), 0, None)
    card = ModelCard(
        algorithm=algorithm,
        pollutant=config.pollutant,
        unit=config.unit,
        features=list(x.columns),
        windows={k: (v[0].to_pydatetime(), v[-1].to_pydatetime()) for k, v in parts.items()},
        hours={k: len(v) for k, v in parts.items()},
        validation_rmse=scores,
        metrics=regression_metrics(scored["reference"], scored["value"]),
        baseline_metrics=regression_metrics(scored["reference"], scored["baseline"]),
        uncertainty={"target": config.confidence, **interval_quality(scored["reference"], scored)},
        epa_targets=check_targets(
            scored["reference"], scored["value"], config.pollutant, config.unit
        ),
        top_features={str(k): float(v) for k, v in shap_importance(chosen, x.loc[test]).items()},
        data_hash=data_hash(x.assign(reference=y)),
        created_at=datetime.now(UTC),
    )
    progress("Done", 1.0)
    return CalibrationResult(card, wrapped, config, scored)


def rolling_calibration(
    sensor_df: pd.DataFrame,
    reference: pd.Series,
    config: CalibrationConfig,
    algorithm: str,
    first_month: str,
    conformal_days: int = 14,
) -> pd.DataFrame:
    """Recalibrate at the start of each month on everything before it, then predict that month.

    The newest ``conformal_days`` of the past set the interval width, so it follows recent errors.
    """
    x_all = calibration_features(sensor_df, config)
    y_all = reference.reindex(x_all.index)
    paired = x_all.notna().all(axis=1) & y_all.notna()
    x, y = x_all[paired], y_all[paired]
    months = pd.DatetimeIndex(x.index).to_period("M")
    parts = []
    for month in months.unique().sort_values():
        if month < pd.Period(first_month, "M"):
            continue
        past = x.index[months < month]
        recent = past[past >= past[-1] - pd.Timedelta(days=conformal_days)]
        older = past[past < recent[0]]
        model = CANDIDATES[algorithm]().fit(x.loc[older], y.loc[older])
        wrapped = conformal_regressor(model, x.loc[recent], y.loc[recent], config.confidence)
        current = x.index[months == month]
        parts.append(predict_interval(wrapped, x.loc[current]).assign(reference=y.loc[current]))
    return pd.concat(parts)
