"""Calibrate a low-cost sensor against a co-located reference (SPEC section 7.3)."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Final

import lightgbm as lgb
import numpy as np
import pandas as pd
from mapie.regression import SplitConformalRegressor
from numpy.typing import NDArray
from pydantic import BaseModel
from sklearn.base import BaseEstimator, RegressorMixin, clone
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import LinearRegression, Ridge
from sklearn.pipeline import Pipeline, make_pipeline
from sklearn.preprocessing import StandardScaler

from .classify import SEED
from .drift import Level, root_mean_square
from .evaluate import regression_metrics
from .explain import shap_importance
from .features import build_features
from .standards import check_targets
from .standards.targets import TargetResult
from .tracking import data_hash
from .uncertainty import conformal_regressor, interval_quality, predict_interval

MIN_HOURS: Final = 24 * 28
MIN_PART: Final = 48
EDGE_HOURS: Final = 24  # above its 24 highest hours, a model has seen too little to learn from
SLOPE_DOUBT: Final = 0.35  # EPA's target for PM2.5 sensors accepts a slope of 1 ± 0.35
MAX_SHIFT: Final = 14  # hours, the furthest that a time zone is from UTC
CLEARLY: Final = 0.2  # how much better the changes must match after a shift
BASELINE: Final = "Linear, sensor signal only"
PARTICLES: Final = ("pm25", "pm10")  # EPA also judges their errors as a share of the level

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


class CalibrationError(ValueError):
    """These readings can't be used for a calibration. The text says why, for the operator."""


class NotEnoughDataError(CalibrationError):
    """Too few hours where both the sensor and the reference reported."""


class ClocksDifferError(CalibrationError):
    """The sensor's hours and the reference's hours are not the same hours."""


class BoundedModel(RegressorMixin, BaseEstimator):  # type: ignore[misc, unused-ignore]
    """A model that is only asked about the range it has learned (ADR-012).

    Trees can't go above the highest value they were trained on, and a line learned on clean days
    is too flat for a smoky one. Both would hide the worst pollution. So past the edge of what was
    learned, the last correction is kept, and the result follows the sensor's signal, as fast as
    the reference did in the dirtier half of the hours. Cleaner hours are mostly noise.

    A signal can also look cleaner than anything the model has seen. It is only followed there when
    the sensor has a ``steady_zero``. In other sensors it means that they have faded.
    """

    def __init__(
        self, estimator: Any, primary: str, inputs: Sequence[str], steady_zero: bool = False
    ):
        self.estimator, self.primary, self.inputs = estimator, primary, inputs
        self.steady_zero = steady_zero

    def fit(self, x: pd.DataFrame, y: pd.Series) -> BoundedModel:
        self.feature_names_in_ = np.array(x.columns, dtype=object)
        inputs = list(self.inputs)
        edge = min(EDGE_HOURS, len(x) // 10)
        ordered = np.sort(x[inputs].to_numpy(dtype=float), axis=0)
        self.low_ = dict(zip(inputs, ordered[edge], strict=True))
        self.high_ = dict(zip(inputs, ordered[-1 - edge], strict=True))
        self.estimator_ = clone(self.estimator).fit(x, y)
        self.usual_ = float(np.median(y))

        signal = x[self.primary].to_numpy(dtype=float)
        turn = -1.0 if np.cov(signal, y)[0, 1] < 0 else 1.0
        # Quantiles, so that a stray spike doesn't decide.
        rise = [float(np.subtract(*np.quantile(v, (0.98, 0.5)))) for v in (y, turn * signal)]
        self.slope_ = turn * rise[0] / rise[1] if rise[1] else 0.0
        return self

    def inside(self, x: pd.DataFrame) -> pd.DataFrame:
        """The same hours, with every input kept to the learned range."""
        return x.assign(
            **{name: x[name].clip(low, self.high_[name]) for name, low in self.low_.items()}
        )

    def beyond(self, x: pd.DataFrame) -> NDArray[np.float64]:
        """What the result gains or loses because the signal is past the learned range."""
        signal = x[self.primary]
        past = signal - signal.clip(self.low_[self.primary], self.high_[self.primary])
        change = np.asarray(past * self.slope_, dtype=float)
        return change if self.steady_zero else np.maximum(change, 0)

    def predict(self, x: Any) -> NDArray[np.float64]:
        names = self.feature_names_in_
        frame = x if isinstance(x, pd.DataFrame) else pd.DataFrame(x, columns=names)
        value = np.asarray(self.estimator_.predict(self.inside(frame)), dtype=float)
        return value + self.beyond(frame)


@dataclass(frozen=True)
class Calibrator:
    """A fitted model with its error range."""

    model: BoundedModel
    regressor: SplitConformalRegressor

    @classmethod
    def conformalize(
        cls, model: BoundedModel, x: pd.DataFrame, y: pd.Series, config: CalibrationConfig
    ) -> Calibrator:
        """Set the width of the range, on hours that come after the model's training."""
        usual = model.usual_ if config.pollutant in PARTICLES else None
        return cls(model, conformal_regressor(model, x, y, config.confidence, usual))

    def predict(self, x: pd.DataFrame) -> pd.DataFrame:
        """Columns value, lo and hi. The range widens the further a signal is past the edge."""
        out = predict_interval(self.regressor, x, floor=None)
        doubt = SLOPE_DOUBT * np.abs(self.model.beyond(x))
        return out.assign(lo=out["lo"] - doubt, hi=out["hi"] + doubt).clip(lower=0)


@dataclass(frozen=True)
class CalibrationConfig:
    """What to calibrate and how to divide the time range.

    ``starts`` fixes the first day of validation, conformalization and test. Without it, the range
    is divided in time order by ``shares``. ``same_unit`` says that the sensor itself reports in the
    reference's unit, rather than a voltage or a count, so its own error can be scored too.
    """

    pollutant: str
    unit: str
    primary: str
    signals: Sequence[str]
    weather: Sequence[str] = ()
    same_unit: bool = False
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
    sensor_metrics: dict[str, float] | None = None  # the sensor's own values, when units agree
    learned_range: tuple[float, float] | None = None  # of the sensor's signal
    usual_level: float | None = None  # of the reference, for sensors that err more in dirty air
    validation_level: float | None = None  # the pollution behind validation_rmse
    uncertainty: dict[str, float]
    epa_targets: TargetResult | None
    top_features: dict[str, float]
    data_hash: str
    created_at: datetime

    def expected_error(self) -> tuple[float, Level | None]:
        """The error of a healthy sensor, and the pollution it was measured in, for drift."""
        known = self.usual_level is not None and self.validation_level is not None
        level = Level(self.usual_level or 0, self.validation_level or 0) if known else None
        return self.validation_rmse[self.algorithm], level


@dataclass
class CalibrationResult:
    card: ModelCard
    model: Calibrator
    config: CalibrationConfig
    test: pd.DataFrame = field(repr=False)  # reference, value, lo, hi, baseline

    def predict(self, sensor_df: pd.DataFrame) -> pd.DataFrame:
        return apply_calibration(self.model, self.config, sensor_df)


def apply_calibration(
    model: Calibrator, config: CalibrationConfig, sensor_df: pd.DataFrame
) -> pd.DataFrame:
    """Calibrate every hour that has all its inputs; other hours come back missing."""
    x = calibration_features(sensor_df, config)
    complete = x[x.notna().all(axis=1)]
    if complete.empty:
        return pd.DataFrame(np.nan, index=x.index, columns=["value", "lo", "hi"])
    return model.predict(complete).reindex(x.index)


def calibration_features(sensor_df: pd.DataFrame, config: CalibrationConfig) -> pd.DataFrame:
    """Current signals, weather and time only, so one reading can be corrected on its own."""
    return build_features(sensor_df, config.signals, config.weather, lags=(), rolling=None)


def _bounded(name: str, config: CalibrationConfig) -> BoundedModel:
    inputs = [*config.signals, *config.weather]
    # In clean air a particle sensor counts nothing, but the zero of a gas sensor wanders.
    return BoundedModel(CANDIDATES[name](), config.primary, inputs, config.pollutant in PARTICLES)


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
    if short := [name for name, part in parts.items() if len(part) < MIN_PART]:
        raise NotEnoughDataError(f"Fewer than {MIN_PART} paired hours for: {', '.join(short)}")
    return parts


def hours_late(signal: pd.Series, reference: pd.Series) -> int:
    """By how many hours the reference runs behind the sensor. 0 when their clocks seem to agree.

    Side by side, both see the air change in the same hour. When the changes match far better
    after a shift, one of them has the wrong time zone, or names its hours by their end.
    """
    # Ranks, so that a few spikes don't decide.
    moves, true = (series.asfreq("h").diff().rank() for series in (signal, reference))
    if moves.nunique() < 2 or true.nunique() < 2:
        return 0
    match = {
        hours: abs(np.nan_to_num(moves.corr(true.shift(-hours), min_periods=MIN_PART)))
        for hours in range(-MAX_SHIFT, MAX_SHIFT + 1)
    }
    best = max(match, key=lambda hours: match[hours])
    return best if match[best] > match[0] + CLEARLY else 0


def _check_clocks(signal: pd.Series, reference: pd.Series) -> None:
    if late := hours_late(signal, reference):
        hours = f"{abs(late)} hour{'s' if abs(late) > 1 else ''}"
        raise ClocksDifferError(
            f"The reference seems to run {hours} {'late' if late > 0 else 'early'}: its changes "
            f"match the sensor's far better when it is moved {hours} "
            f"{'back' if late > 0 else 'forward'}. Check both time zones, and that both name each "
            "hour by its start."
        )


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
    _check_clocks(sensor_df[config.primary], reference)
    parts = _divide(pd.DatetimeIndex(x.index), config)
    train, validation = parts["train"], parts["validation"]
    fit_rows = train.append(validation)

    scores: dict[str, float] = {}
    for i, name in enumerate(config.candidates):
        progress("Train", 0.15 + 0.4 * i / len(config.candidates))
        model = _bounded(name, config).fit(x.loc[train], y.loc[train])
        scores[name] = regression_metrics(y.loc[validation], model.predict(x.loc[validation]))[
            "rmse"
        ]
    algorithm = min(scores, key=lambda name: scores[name])

    progress("Validate", 0.6)
    chosen = _bounded(algorithm, config).fit(x.loc[fit_rows], y.loc[fit_rows])
    signal = [config.primary]
    baseline = LinearRegression().fit(x.loc[fit_rows, signal], y.loc[fit_rows])

    progress("Conformalize", 0.75)
    held_out = parts["conformalization"]
    calibrator = Calibrator.conformalize(chosen, x.loc[held_out], y.loc[held_out], config)

    progress("Score", 0.85)
    test = parts["test"]
    scored = calibrator.predict(x.loc[test])
    scored.insert(0, "reference", y.loc[test])
    scored["baseline"] = np.clip(baseline.predict(x.loc[test, signal]), 0, None)
    particles = config.pollutant in PARTICLES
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
        sensor_metrics=regression_metrics(scored["reference"], x.loc[test, config.primary])
        if config.same_unit
        else None,
        learned_range=(chosen.low_[config.primary], chosen.high_[config.primary]),
        usual_level=chosen.usual_ if particles else None,
        validation_level=root_mean_square(y.loc[validation], chosen.usual_) if particles else None,
        uncertainty={"target": config.confidence, **interval_quality(scored["reference"], scored)},
        epa_targets=check_targets(
            scored["reference"], scored["value"], config.pollutant, config.unit
        ),
        top_features={
            str(k): float(v)
            for k, v in shap_importance(chosen.estimator_, chosen.inside(x.loc[test])).items()
        },
        data_hash=data_hash(x.assign(reference=y)),
        created_at=datetime.now(UTC),
    )
    progress("Done", 1.0)
    return CalibrationResult(card, calibrator, config, scored)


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
        model = _bounded(algorithm, config).fit(x.loc[older], y.loc[older])
        calibrator = Calibrator.conformalize(model, x.loc[recent], y.loc[recent], config)
        current = x.index[months == month]
        parts.append(calibrator.predict(x.loc[current]).assign(reference=y.loc[current]))
    return pd.concat(parts)
