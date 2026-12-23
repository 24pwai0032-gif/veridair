from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from veridair_ml.cleaning import Flag, clean, fill_short_gaps, flag_outliers, isolated_spikes


def _series(values: list[float]) -> pd.Series:
    return pd.Series(values, index=pd.date_range("2024-01-01", periods=len(values), freq="h"))


def test_short_gap_is_filled_and_long_gap_is_untouched() -> None:
    nan = np.nan
    filled, flag = fill_short_gaps(_series([1, nan, nan, nan, 5, nan, nan, nan, nan, 10]))
    assert filled.iloc[1:4].tolist() == [2, 3, 4]
    assert filled.iloc[5:9].isna().all()
    assert flag.tolist() == [False, True, True, True, False, False, False, False, False, False]


def test_gaps_at_the_edges_are_not_extrapolated() -> None:
    filled, flag = fill_short_gaps(_series([np.nan, 1, 2, np.nan]))
    assert filled.isna().tolist() == [True, False, False, True]
    assert not flag.any()


def test_outlier_is_flagged_but_kept() -> None:
    rng = np.random.default_rng(0)
    values = rng.normal(50, 2, 400)
    values[300] = 500
    frame = pd.DataFrame({"s1": values}, index=pd.date_range("2024-01-01", periods=400, freq="h"))
    result = clean(frame)
    assert result.flags["s1"].iloc[300] == Flag.OUTLIER
    assert result.data["s1"].iloc[300] == 500


def test_outlier_check_never_looks_ahead() -> None:
    values = _series(list(np.random.default_rng(1).normal(10, 1, 300)))
    pd.testing.assert_series_equal(flag_outliers(values)[:200], flag_outliers(values[:200]))


def test_sentinel_sparse_column_and_labels() -> None:
    index = pd.date_range("2024-01-01", periods=100, freq="h")
    frame = pd.DataFrame({"s1": 1.0, "no2_gt": 2.0, "nmhc_gt": -200.0}, index=index)
    frame.iloc[10, [0, 1]] = -200.0
    result = clean(frame, no_interpolation=["no2_gt"])
    assert set(result.dropped) == {"nmhc_gt"}
    assert result.flags["s1"].iloc[10] == Flag.INTERPOLATED
    assert result.data["s1"].iloc[10] == 1.0
    assert result.flags["no2_gt"].iloc[10] == Flag.MISSING  # a label is never invented
    assert np.isnan(result.data["no2_gt"].iloc[10])
    assert result.summary().loc["s1", "interpolated"] == 0.01


def test_missing_hours_become_rows() -> None:
    index = pd.DatetimeIndex(["2024-01-01 00:00", "2024-01-01 02:00"])
    assert len(clean(pd.DataFrame({"s1": [1.0, 3.0]}, index=index)).data) == 3


def test_bad_index_is_rejected() -> None:
    with pytest.raises(TypeError):
        clean(pd.DataFrame({"s1": [1.0]}))
    twice = pd.DatetimeIndex(["2024-01-01", "2024-01-01"])
    with pytest.raises(ValueError, match="Duplicate"):
        clean(pd.DataFrame({"s1": [1.0, 2.0]}, index=twice))


def _spikes(values: list[float], flags: list[int]) -> list[int]:
    hours = pd.date_range("2024", periods=len(values), freq="h")
    found = isolated_spikes(pd.Series(values, hours, dtype=float), pd.Series(flags, hours))
    return [i for i, spike in enumerate(found) if spike]


def test_a_fault_towers_over_the_hours_beside_it() -> None:
    assert _spikes([20, 800, 22, 21], [0, 2, 0, 0]) == [1]
    assert _spikes([180, 190, 4000, 200], [2, 2, 2, 2]) == [2]  # during a real episode


def test_a_real_peak_is_not_a_fault() -> None:
    # The top of a peak can be the only hour that is unusual for the week. It's still real.
    assert _spikes([150, 190, 260, 185, 140], [0, 0, 2, 0, 0]) == []
    assert _spikes([70, 376, 179, 150], [0, 2, 2, 0]) == []  # smoke arrives within the hour


def test_a_fault_on_the_first_day_is_found() -> None:
    values = _series([20 + float(np.sin(h)) for h in range(30)])
    values.iloc[2] = 800
    assert flag_outliers(values).tolist() == [h == 2 for h in range(30)]
    assert not flag_outliers(values.iloc[:20]).any()  # less than a day says nothing


@pytest.mark.parametrize("start", range(0, 24, 3))
def test_an_ordinary_day_is_not_unusual_whenever_the_data_starts(start: int) -> None:
    times = pd.date_range("2026-01-01", periods=96 * 10, freq="15min") + pd.Timedelta(hours=start)
    daily = 40 + 20 * np.sin(2 * np.pi * (times.hour + times.minute / 60) / 24)
    result = clean(pd.DataFrame({"pm": daily}, index=times), freq="15min")
    assert (result.flags["pm"] == Flag.OK).all()


def test_a_gap_beside_a_fault_is_not_filled_from_it() -> None:
    hours = pd.date_range("2024", periods=60, freq="h")
    values = pd.Series(20 + np.sin(np.arange(60.0)), hours)
    values.iloc[40], values.iloc[41:43] = 800, np.nan
    result = clean(values.to_frame("pm"))
    assert result.data["pm"].iloc[40] == 800  # still there, and flagged
    assert result.flags["pm"].iloc[39:44].tolist() == [0, 2, 1, 1, 0]
    assert result.data["pm"].iloc[41:43].between(19, 21).all()
    assert isolated_spikes(result.data["pm"], result.flags["pm"]).sum() == 1


def test_next_to_a_gap_the_other_hour_decides() -> None:
    gap = float("nan")
    assert _spikes([gap, 900, 25], [3, 2, 0]) == [1]
    assert _spikes([30, 28, 900], [0, 0, 2]) == [2]  # the newest hour, until the next one arrives
    assert _spikes([gap, 900, gap], [3, 2, 3]) == []  # nothing to compare it with
