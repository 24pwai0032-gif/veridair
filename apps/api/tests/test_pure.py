"""Logic that needs no database."""

from __future__ import annotations

from io import BytesIO
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from veridair_api.services.csv_format import CsvError, read_csv, split_sensors
from veridair_api.services.downsample import lttb
from veridair_api.services.exceedance import current_value, daily_exceedances, rule_for
from veridair_api.services.storage import LocalStore
from veridair_ml.standards import load_standard

WHO, EPA = load_standard("who_aqg_2021"), load_standard("us_epa_2024")


def test_lttb_keeps_ends_peaks_and_order() -> None:
    x = np.arange(50_000, dtype=float)
    y = np.sin(x / 900)
    y[31_234] = 40
    keep = lttb(x, y, 2000)
    assert len(keep) == 2000
    assert (np.diff(keep) > 0).all()
    assert (keep[0], keep[-1]) == (0, 49_999)
    assert 31_234 in keep


def test_lttb_edge_cases() -> None:
    x = np.arange(100, dtype=float)
    assert len(lttb(x, x, 200)) == 100
    assert len(lttb(x, np.full(100, np.nan), 10)) == 10
    holes = np.where(x % 7 == 0, np.nan, x)
    assert len(lttb(x, holes, 10)) == 10


def _csv(text: str) -> pd.DataFrame:
    return read_csv(BytesIO(text.encode()))


def test_csv_round_trip() -> None:
    hours = pd.date_range("2026-01-01", periods=48, freq="h")
    lines = ["Timestamp,Sensor,Value,Pollutant,Unit,Site,Temp_C"]
    lines += [f"{t.isoformat()}Z,A1,{10 + i % 5},PM2.5,µg/m3,Roof,20" for i, t in enumerate(hours)]
    del lines[6:8]  # a two-hour gap
    (sensor,) = split_sensors(_csv("\n".join(lines)))
    assert sensor.details["pollutant"] == "pm25"
    assert sensor.details["unit"] == "ug/m3"
    assert sensor.details["site"] == "Roof"
    assert len(sensor.readings) == 48
    assert (sensor.readings["quality_flag"] == 1).sum() == 2
    assert sensor.readings["raw_value"].isna().sum() == 2


def test_reference_gaps_are_never_filled() -> None:
    lines = ["timestamp,sensor,value,reference"]
    lines += [f"2026-01-01T{h:02d}:00:00Z,R,5,true" for h in range(24) if h not in (5, 6)]
    (sensor,) = split_sensors(_csv("\n".join(lines)))
    assert len(sensor.readings) == 22


def test_sub_hourly_data_keeps_its_interval() -> None:
    times = pd.date_range("2026-01-01", periods=288, freq="5min")
    lines = ["timestamp,sensor,value", *(f"{t.isoformat()}Z,A,{i}" for i, t in enumerate(times))]
    (sensor,) = split_sensors(_csv("\n".join(lines)))
    assert len(sensor.readings) == 288


def test_sentinel_becomes_missing() -> None:
    lines = ["timestamp,sensor,value"]
    lines += [f"2026-01-01T{h:02d}:00:00Z,A,{-999 if h > 10 else 5}" for h in range(24)]
    (sensor,) = split_sensors(_csv("\n".join(lines)), sentinel=-999)
    assert len(sensor.readings) == 11


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("", "readable"),
        ("a,b\n1,2", "Missing columns: timestamp, sensor, value"),
        ("timestamp,sensor,value", "no rows"),
        ("timestamp,sensor,value\nyesterday,A,1", "Row 2: 'yesterday'"),
        ("timestamp,sensor,value\n2026-01-01T00:00:00Z,A,high", "Row 2: value 'high'"),
        ("timestamp,sensor,value\n2026-01-01T00:00:00Z,,1", "sensor name"),
    ],
)
def test_csv_errors_say_what_to_fix(text: str, message: str) -> None:
    with pytest.raises(CsvError, match=message):
        _csv(text)


def test_unknown_pollutant_is_refused() -> None:
    frame = _csv("timestamp,sensor,value,pollutant\n2026-01-01T00:00:00Z,A,1,argon")
    with pytest.raises(CsvError, match="pollutant"):
        split_sensors(frame)


def _hourly(values: list[float], half_width: float = 0) -> pd.DataFrame:
    index = pd.date_range("2026-01-01", periods=len(values), freq="h", tz="UTC")
    value = pd.Series(values, index=index, dtype=float)
    return pd.DataFrame({"value": value, "lo": value - half_width, "hi": value + half_width})


def test_exceedance_range_follows_the_interval() -> None:
    hourly = _hourly([14] * 24 + [16] * 24 + [30] * 24 + [5] * 24, half_width=3)
    days = daily_exceedances(hourly, WHO, "pm25", "ug/m3", "UTC")
    assert days["exceeds"].tolist() == [False, True, True, False]
    assert (days["at_least"].sum(), days["at_most"].sum()) == (1, 3)


def test_days_are_local_and_need_enough_hours() -> None:
    hourly = _hourly([20.0] * 48)
    days = daily_exceedances(hourly, WHO, "pm25", "ug/m3", "Asia/Karachi")  # UTC+5
    assert [str(d.date()) for d in days.index] == ["2026-01-01", "2026-01-02"]
    assert str(days.index.tz) == "Asia/Karachi"


def test_index_standard_uses_the_daily_peak() -> None:
    values = [20.0] * 24
    values[12] = 150.0
    days = daily_exceedances(_hourly(values), EPA, "no2", "ppb", "UTC")
    assert days["exceeds"].tolist() == [True]


def test_rules_come_from_the_standard() -> None:
    who, epa = rule_for(WHO, "no2"), rule_for(EPA, "pm25")
    assert who is not None
    assert (who.limit, who.unit, who.allowed_per_year) == (25, "ug/m3", 4)
    assert epa is not None
    assert epa.limit == 35.4
    assert rule_for(WHO, "o3") is None
    assert rule_for(load_standard("course_3band"), "no2") is None


def test_current_value_needs_a_mostly_full_window() -> None:
    series = _hourly([10.0] * 24)["value"]
    assert current_value(series, "24h") == 10
    assert current_value(series[:10], "24h") is None
    assert current_value(series[:1], "1h") == 10


def test_object_keys_cannot_escape(tmp_path: Path) -> None:
    store = LocalStore(tmp_path / "objects")
    store.new("a/b.txt").write_text("x")
    assert store.exists("a/b.txt")
    with pytest.raises(ValueError, match="leaves"):
        store.path("../../secret")
