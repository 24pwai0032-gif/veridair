"""Cleaning rules from SPEC section 7.1. Nothing is silently dropped: every change is flagged."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from enum import IntEnum
from typing import Final

import numpy as np
import pandas as pd

SPIKE: Final = 3.0


class Flag(IntEnum):
    """Same codes as ``readings.quality_flag`` in the database."""

    OK = 0
    INTERPOLATED = 1
    OUTLIER = 2
    MISSING = 3


@dataclass(frozen=True)
class CleanResult:
    data: pd.DataFrame
    flags: pd.DataFrame
    dropped: dict[str, float]  # column -> share missing

    def summary(self) -> pd.DataFrame:
        """Share of hours with each flag, per column."""
        shares = {flag.name.lower(): (self.flags == flag.value).mean().round(4) for flag in Flag}
        return pd.DataFrame(shares)


def replace_sentinel(frame: pd.DataFrame, sentinel: float = -200.0) -> pd.DataFrame:
    return frame.mask(frame == sentinel)


def drop_sparse(
    frame: pd.DataFrame, max_missing: float = 0.8
) -> tuple[pd.DataFrame, dict[str, float]]:
    missing = frame.isna().mean()
    sparse = missing[missing > max_missing]
    return frame.drop(columns=sparse.index), {str(k): float(v) for k, v in sparse.items()}


def fill_short_gaps(series: pd.Series, max_gap: int = 3) -> tuple[pd.Series, pd.Series]:
    """Interpolate gaps of at most ``max_gap`` steps; leave longer gaps completely untouched.

    ``Series.interpolate(limit=3)`` would also fill the first three hours of a long gap, so gaps
    are measured first.
    """
    missing = series.isna()
    run = (missing != missing.shift()).cumsum()
    short = missing & (missing.groupby(run).transform("size") <= max_gap)
    filled = series.where(~short, series.interpolate(method="time", limit_area="inside"))
    return filled, short & filled.notna()


def flag_outliers(
    series: pd.Series, window: int = 24 * 7, n_mads: float = 5.0, day: int = 24
) -> pd.Series:
    """True where a value is more than ``n_mads`` MADs from the trailing rolling median.

    The first ``day`` of values has too little behind it, so it is judged by its own median.
    """
    median = series.rolling(window, min_periods=day).median().bfill()
    mad = (series - median).abs().rolling(window, min_periods=day).median().bfill()
    return ((series - median).abs() > n_mads * mad) & (mad > 0)


def isolated_spikes(values: pd.Series, flags: pd.Series) -> pd.Series:
    """Outliers above ``SPIKE`` times both hours beside them, which is a fault in the sensor.

    Being unusual for the week is not enough, because the top of a real peak is that too. But
    pollution builds and fades over hours, so a real peak doesn't tower over its neighbours. When
    one of those hours is missing, the other decides. Both series must be hourly without gaps in
    their index.
    """
    beside = np.fmax(values.shift(1), values.shift(-1))
    return (flags == Flag.OUTLIER) & (values > SPIKE * beside)


def clean(
    frame: pd.DataFrame,
    *,
    sentinel: float | None = -200.0,
    max_missing: float = 0.8,
    max_gap: int = 3,
    no_interpolation: Sequence[str] = (),
    freq: str = "h",
) -> CleanResult:
    """Clean a frame that reports every ``freq``.

    ``max_gap`` is in hours, and the outlier window is always a week.

    ``no_interpolation`` lists reference columns. A label must be something the analyser measured,
    so gaps in those columns stay missing.
    """
    if not isinstance(frame.index, pd.DatetimeIndex):
        raise TypeError("clean() needs a DatetimeIndex")
    if frame.index.has_duplicates:
        raise ValueError("Duplicate timestamps")
    data = frame.sort_index().asfreq(freq)
    first, second = pd.date_range("2000-01-01", periods=2, freq=freq)
    per_hour = 3600 / (second - first).total_seconds()
    if sentinel is not None:
        data = replace_sentinel(data, sentinel)
    data, dropped = drop_sparse(data, max_missing)

    flags = pd.DataFrame(np.int8(Flag.OK), index=data.index, columns=data.columns)
    for column in data.columns:
        day = max(24, round(24 * per_hour))
        outlier = flag_outliers(data[column], max(24, round(24 * 7 * per_hour)), day=day)
        flags.loc[outlier, column] = Flag.OUTLIER
        if column not in no_interpolation:
            # A gap beside a fault must not be filled from the faulty value.
            fault = isolated_spikes(data[column], flags[column])
            sound = data[column].mask(fault)
            filled, interpolated = fill_short_gaps(sound, int(max_gap * per_hour))
            data[column] = filled.where(~fault, data[column])
            flags.loc[interpolated & ~fault, column] = Flag.INTERPOLATED
        flags.loc[data[column].isna(), column] = Flag.MISSING
    return CleanResult(data, flags, dropped)
