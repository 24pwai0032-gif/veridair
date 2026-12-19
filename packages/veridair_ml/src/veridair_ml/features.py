"""Features that use only the present and the past, and never a reference column."""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
import pandas as pd

REFERENCE_SUFFIX = "_gt"


class LeakageError(ValueError):
    """A reference (ground-truth) column was about to be used as a feature."""


def assert_no_reference(columns: Sequence[str]) -> None:
    leaked = [c for c in columns if REFERENCE_SUFFIX in c.lower() or "(gt)" in c.lower()]
    if leaked:
        raise LeakageError(f"Reference columns cannot be features: {leaked}")


def time_features(index: pd.DatetimeIndex) -> pd.DataFrame:
    hour, dow = 2 * np.pi * index.hour / 24, 2 * np.pi * index.dayofweek / 7
    return pd.DataFrame(
        {
            "hour_sin": np.sin(hour),
            "hour_cos": np.cos(hour),
            "dow_sin": np.sin(dow),
            "dow_cos": np.cos(dow),
        },
        index=index,
    )


def build_features(
    data: pd.DataFrame,
    sensors: Sequence[str],
    weather: Sequence[str] = (),
    *,
    lags: Sequence[int] = (1, 3),
    rolling: int | None = 3,
) -> pd.DataFrame:
    """Current signals, weather, cyclic time, lagged signals and trailing rolling means."""
    assert_no_reference([*sensors, *weather])
    if not isinstance(data.index, pd.DatetimeIndex) or data.index.freq is None:
        raise ValueError("Lags need a regular hourly index; run clean() first")
    signals = data[list(sensors)]
    parts = [signals, data[list(weather)], time_features(data.index)]
    parts += [signals.shift(lag).add_suffix(f"_lag{lag}") for lag in lags]
    if rolling:
        parts.append(signals.rolling(rolling, min_periods=1).mean().add_suffix(f"_mean{rolling}"))
    out = pd.concat(parts, axis=1)
    assert_no_reference(list(out.columns))
    return out
