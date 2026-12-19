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


def test_only_lone_outliers_count_as_spikes() -> None:
    flags = pd.Series([0, 2, 0, 0, 2, 2, 2, 0, 2], index=pd.date_range("2024", periods=9, freq="h"))
    assert isolated_spikes(flags).tolist() == [
        False, True, False, False, False, False, False, False, True
    ]  # fmt: skip
