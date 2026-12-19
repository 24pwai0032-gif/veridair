from __future__ import annotations

from datetime import UTC, datetime

import pandas as pd

from veridair_ml.simulate import demo_sites, network_csv

END = datetime(2026, 6, 1, tzinfo=UTC)


def _network(days: int = 60) -> pd.DataFrame:
    return network_csv(demo_sites(), END, days)


def test_the_same_seed_gives_the_same_network() -> None:
    pd.testing.assert_frame_equal(_network(10), _network(10))


def test_low_cost_sensors_are_wrong_and_one_fades() -> None:
    wide = _network().pivot(index="timestamp", columns="sensor", values="value")
    ratio = wide["Campus PM-01"] / wide["Campus reference PM2.5"]
    assert ratio.median() > 1.3  # reads high, as light-scattering sensors do in damp air
    faded = (wide["Ring road PM-02"] / wide["Ring road reference PM2.5"]).dropna()
    assert faded.tail(48).median() < 0.85 * faded.head(24 * 40).median()


def test_gaps_and_spikes_are_left_for_cleaning() -> None:
    frame = _network()
    assert frame.groupby("sensor").size().max() < 60 * 24
    sensor = frame.loc[frame["sensor"] == "Park PM-04", "value"]
    assert sensor.max() > 10 * sensor.median()
