"""A made-up sensor network for demos and tests. None of these values were ever measured."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Final

import numpy as np
import pandas as pd

NOTICE: Final = "Simulated data. These are not real measurements."


@dataclass(frozen=True)
class SimulatedSensor:
    """How a low-cost sensor distorts the truth. The defaults describe a reference instrument."""

    name: str
    pollutant: str
    unit: str
    reference: bool = False
    gain: float = 1.0
    offset: float = 0.0
    humidity: float = 0.0  # extra response in damp air, strongest near saturation
    temperature: float = 0.0  # response lost for each degree above 20 °C, as a share
    noise: float = 0.02  # as a share of the reading
    drift_after: float = 1.0  # when the response starts to fade, as a share of the period
    drift_per_day: float = 0.0


@dataclass(frozen=True)
class SimulatedSite:
    name: str
    lat: float
    lon: float
    pollution: float  # 1 is a typical site
    sensors: Sequence[SimulatedSensor]


def _smooth_noise(rng: np.random.Generator, hours: int, memory: float) -> np.ndarray:
    """Standard-normal noise in which each hour remembers the one before."""
    steps = rng.normal(0, np.sqrt(1 - memory**2), hours)
    out = np.empty(hours)
    level = rng.normal()
    for i, step in enumerate(steps):
        level = memory * level + step
        out[i] = level
    return out


def conditions(index: pd.DatetimeIndex, rng: np.random.Generator) -> pd.DataFrame:
    afternoon = np.sin(2 * np.pi * (index.hour.to_numpy() - 9) / 24)
    temp = 21 + 7 * afternoon + 3 * _smooth_noise(rng, len(index), 0.98)
    humidity = 58 - 1.6 * (temp - 21) + 9 * _smooth_noise(rng, len(index), 0.95)
    return pd.DataFrame({"temp_c": temp, "rh_pct": np.clip(humidity, 12, 92)}, index=index)


def true_level(
    index: pd.DatetimeIndex, pollutant: str, pollution: float, rng: np.random.Generator
) -> np.ndarray:
    """Concentration with morning and evening peaks: PM2.5 in µg/m³, NO2 in ppb."""
    hour = index.hour.to_numpy()
    peaks = np.exp(-((hour - 8) ** 2) / 8) + np.exp(-((hour - 20) ** 2) / 10)
    typical, spread = {"pm25": (16.0, 0.38), "no2": (19.0, 0.3)}[pollutant]
    # Quiet days are counted from the start, so the story is the same whichever day it ends on.
    weekend = np.where(np.arange(len(index)) // 24 % 7 >= 5, 0.85, 1.0)
    level = typical * pollution * weekend * (0.75 + 0.6 * peaks)
    return np.asarray(level * np.exp(spread * _smooth_noise(rng, len(index), 0.97)))


def observe(
    truth: np.ndarray,
    weather: pd.DataFrame,
    sensor: SimulatedSensor,
    rng: np.random.Generator,
) -> np.ndarray:
    damp = weather["rh_pct"].to_numpy() / 100
    warmth = weather["temp_c"].to_numpy() - 20
    days = np.arange(len(truth)) / 24
    faded = np.clip(days - sensor.drift_after * days[-1], 0, None) * sensor.drift_per_day
    response = sensor.gain * (1 + sensor.humidity * damp**2 / (1.05 - damp))
    response = response * (1 - sensor.temperature * warmth) * np.clip(1 - faded, 0.2, 1)
    noisy = sensor.offset + truth * response
    return np.asarray(np.maximum(noisy * (1 + rng.normal(0, sensor.noise, len(truth))), 0))


def network_csv(
    sites: Sequence[SimulatedSite], end: datetime, days: int, seed: int = 42
) -> pd.DataFrame:
    """Hourly readings in Veridair's upload format, with gaps and a few spikes left in.

    Whole days are simulated and hours after ``end`` dropped, so the same seed always tells the
    same story.
    """
    rng = np.random.default_rng(seed)
    last = pd.Timestamp(end)
    index = pd.date_range(end=last.ceil("D"), periods=days * 24, freq="h", inclusive="left")
    index = index.rename("timestamp")
    weather = conditions(index, rng)
    parts = []
    for site in sites:
        truth = {
            pollutant: true_level(index, pollutant, site.pollution, rng)
            for pollutant in sorted({s.pollutant for s in site.sensors})
        }
        for sensor in site.sensors:
            values = observe(truth[sensor.pollutant], weather, sensor, rng)
            if not sensor.reference:
                values[rng.choice(len(index), 3, replace=False)] *= 40
            frame = weather.round(1).assign(
                sensor=sensor.name, value=values.round(2), reference=sensor.reference
            )
            frame["site"], frame["lat"], frame["lon"] = site.name, site.lat, site.lon
            frame["pollutant"], frame["unit"] = sensor.pollutant, sensor.unit
            frame["vendor"] = "Simulated"
            lost = rng.random(len(index)) < 0.02
            outage = int(rng.integers(0, len(index) * 7 // 10))  # never in the newest readings
            lost[outage : outage + int(rng.integers(12, 48))] = True
            parts.append(frame[~lost])
    frame = pd.concat(parts)
    return frame[frame.index <= last].reset_index()


def demo_sites() -> list[SimulatedSite]:
    """Five sites in different states: healthy, drifting, and never calibrated."""

    def pm25(name: str, **faults: float) -> SimulatedSensor:
        defaults = {"gain": 1.35, "offset": 3.0, "humidity": 0.2, "noise": 0.07}
        return SimulatedSensor(name, "pm25", "ug/m3", **(defaults | faults))  # type: ignore[arg-type]

    def no2(name: str, **faults: float) -> SimulatedSensor:
        defaults = {"gain": 0.7, "offset": 6.0, "temperature": 0.018, "noise": 0.07}
        return SimulatedSensor(name, "no2", "ppb", **(defaults | faults))  # type: ignore[arg-type]

    return [
        SimulatedSite(
            "University campus",
            34.0015,
            71.4855,
            0.9,
            [
                SimulatedSensor("Campus reference PM2.5", "pm25", "ug/m3", reference=True),
                SimulatedSensor("Campus reference NO2", "no2", "ppb", reference=True),
                pm25("Campus PM-01"),
                no2("Campus NO2-01"),
            ],
        ),
        SimulatedSite(
            "Ring road",
            33.9790,
            71.5310,
            1.5,
            [
                SimulatedSensor("Ring road reference PM2.5", "pm25", "ug/m3", reference=True),
                pm25("Ring road PM-02", drift_after=0.86, drift_per_day=0.035),
            ],
        ),
        SimulatedSite("Old city market", 34.0090, 71.5770, 1.3, [pm25("Market PM-03", gain=1.5)]),
        SimulatedSite(
            "Riverside park", 34.0330, 71.5540, 0.6, [pm25("Park PM-04"), no2("Park NO2-02")]
        ),
        SimulatedSite("Industrial estate", 34.0060, 71.4120, 1.9, [pm25("Estate PM-05")]),
    ]
