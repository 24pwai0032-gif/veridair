"""Tell operators when a calibration has stopped being right (SPEC section 7.4)."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Final, Literal

import numpy as np
import pandas as pd

ERROR_RATIO: Final = 1.5
CONSECUTIVE_DAYS: Final = 3
DRIFT_SHARE: Final = 0.5
MIN_HOURS_PER_WINDOW: Final = 48


@dataclass(frozen=True)
class DriftEvent:
    kind: Literal["error_drift", "input_drift"]
    detected_at: datetime
    score: float
    threshold: float
    details: dict[str, Any]


def rolling_error(
    calibrated: pd.Series, reference: pd.Series, validation_rmse: float, window_days: int = 7
) -> pd.DataFrame:
    """Daily 7-day RMSE, the alert threshold, and whether an alert is active that day."""
    squared = ((calibrated - reference) ** 2).dropna().asfreq("h")
    window = squared.rolling(f"{window_days}D")
    rmse = np.sqrt(window.mean()).where(window.count() >= MIN_HOURS_PER_WINDOW)
    daily = rmse.resample("D").last()
    threshold = ERROR_RATIO * validation_rmse
    over = (daily > threshold).astype(int)
    alert = over.rolling(CONSECUTIVE_DAYS).sum() == CONSECUTIVE_DAYS
    return pd.DataFrame({"rmse": daily, "threshold": threshold, "alert": alert})


def error_drift(
    calibrated: pd.Series, reference: pd.Series, validation_rmse: float
) -> list[DriftEvent]:
    """One event each time the error has been too high for three days in a row."""
    daily = rolling_error(calibrated, reference, validation_rmse)
    both = pd.DataFrame({"calibrated": calibrated, "reference": reference}).dropna()
    week = both.asfreq("h").rolling("7D").mean().resample("D").last()
    daily["reference_mean"] = week["reference"]
    daily["bias"] = week["calibrated"] - week["reference"]
    started = daily["alert"] & ~daily["alert"].shift(fill_value=False)
    return [
        DriftEvent(
            kind="error_drift",
            detected_at=pd.Timestamp(str(day)).to_pydatetime(),
            score=float(row["rmse"]),
            threshold=float(row["threshold"]),
            details={
                "validation_rmse": validation_rmse,
                "days_over": CONSECUTIVE_DAYS,
                # A fading sensor is off in one direction. An episode of high pollution also
                # raises the error, so the operator needs the level to tell the two apart.
                "bias": float(row["bias"]),
                "reference_mean": float(row["reference_mean"]),
            },
        )
        for day, row in daily[started].iterrows()
    ]


def input_drift(
    training: pd.DataFrame, recent: pd.DataFrame, columns: Sequence[str]
) -> DriftEvent | None:
    """Compare the last two weeks of inputs with the training window, with Evidently.

    This works without a reference, but it can't tell a faulty sensor from a change of season.
    It is a prompt to look, not proof of a fault.
    """
    from evidently import DataDefinition, Dataset, Report
    from evidently.presets import DataDriftPreset

    names = list(columns)
    definition = DataDefinition(numerical_columns=names)
    preset = DataDriftPreset(method="wasserstein", drift_share=DRIFT_SHARE)
    result = Report([preset]).run(
        Dataset.from_pandas(recent[names].dropna(), definition),
        Dataset.from_pandas(training[names].dropna(), definition),
    )
    metrics = result.dict()["metrics"]
    share = float(metrics[0]["value"]["share"])
    if share <= DRIFT_SHARE:
        return None
    scores = {m["config"]["column"]: float(m["value"]) for m in metrics[1:]}
    return DriftEvent(
        kind="input_drift",
        detected_at=pd.Timestamp(recent.index.max()).to_pydatetime(),
        score=share,
        threshold=DRIFT_SHARE,
        details={"distance": dict(sorted(scores.items(), key=lambda kv: -kv[1]))},
    )
