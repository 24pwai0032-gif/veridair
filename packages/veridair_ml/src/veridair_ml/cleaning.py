"""Cleaning rules from SPEC section 7.1. Nothing is silently dropped: every change is flagged."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from enum import IntEnum

import numpy as np
import pandas as pd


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


def flag_outliers(series: pd.Series, window: int = 24 * 7, n_mads: float = 5.0) -> pd.Series:
    """True where a value is more than ``n_mads`` MADs from the trailing rolling median."""
    rolling = series.rolling(window, min_periods=24)
    median = rolling.median()
    mad = (series - median).abs().rolling(window, min_periods=24).median()
    return ((series - median).abs() > n_mads * mad) & (mad > 0)


def isolated_spikes(flags: pd.Series) -> pd.Series:
    """Outliers that last one hour, with no outlier in the hour before or after.

    A pollution episode builds and fades over hours, so a lone jump is almost always a fault in
    the sensor. ``flags`` must be hourly without gaps in its index.
    """
    outlier = flags == Flag.OUTLIER
    before = outlier.shift(1, fill_value=False)
    after = outlier.shift(-1, fill_value=False)
    return outlier & ~before & ~after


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
        outlier = flag_outliers(data[column], window=max(24, round(24 * 7 * per_hour)))
        flags.loc[outlier, column] = Flag.OUTLIER
        if column not in no_interpolation:
            data[column], interpolated = fill_short_gaps(data[column], int(max_gap * per_hour))
            flags.loc[interpolated, column] = Flag.INTERPOLATED
        flags.loc[data[column].isna(), column] = Flag.MISSING
    return CleanResult(data, flags, dropped)
