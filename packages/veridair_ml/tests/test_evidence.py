"""Judging a place by the evidence around it, on made-up cities where the truth is known."""

from datetime import date

import numpy as np
import pandas as pd
import pytest

from veridair_ml.evidence import (
    COLUMNS,
    DIRTY_AIR,
    ELSEWHERE,
    KINDS,
    Evidence,
    Kind,
    fit_evidence,
    judge,
    region_of,
)


def made_up(cities: dict[str, int], seed: int = 0) -> pd.DataFrame:
    """In Europe's clean air the sensors miss 5 µg/m³, which hardly matters on dirty days. Each city
    has an error of its own, which is what makes a new city harder than a new day."""
    rng = np.random.default_rng(seed)
    parts = []
    for region, count in cities.items():
        missed = {"Europe": 5.0}.get(region, 0.0)
        typical = {"South Asia": 60.0}.get(region, 12.0)
        for city in range(count):
            own = rng.normal(0, 0.15)
            for monitor in range(2):
                official = typical * np.exp(rng.normal(0, 0.7, 40))
                noise = rng.normal(own, 0.2, 40)
                parts.append(
                    pd.DataFrame(
                        {
                            "monitor": f"{region} {city} {monitor}",
                            "city": str(city),
                            "region": region,
                            "official": official,
                            "sensors": np.maximum(official - missed, 0.3) * np.exp(noise),
                            "count": rng.integers(1, 6, 40),
                            "sensor_community": rng.integers(0, 2, 40),
                            "monitors": official * np.exp(noise / 2),
                            "model": official * 1.3 * np.exp(rng.normal(own, 0.4, 40)),
                        }
                    )
                )
    return pd.concat(parts, ignore_index=True)


@pytest.fixture(scope="module")
def table() -> pd.DataFrame:
    return made_up({"Europe": 24, "South Asia": 14, "Oceania": 4})


@pytest.fixture(scope="module")
def evidence(table: pd.DataFrame) -> Evidence:
    return Evidence(
        start=date(2026, 1, 1),
        end=date(2026, 12, 31),
        monitors=table["monitor"].nunique(),
        days=len(table),
        formulas={kind: fit_evidence(table, kind, rows=200) for kind in KINDS},
    )


@pytest.mark.parametrize("kind", KINDS)
def test_ranges_hold_in_unseen_cities(evidence: Evidence, kind: Kind) -> None:
    tested = evidence.formulas[kind].tested
    assert set(tested) == {"Europe", "South Asia", ELSEWHERE, DIRTY_AIR}  # 4 cities are too few
    # The aim is 0.9. With so few cities, the share itself is only known to about 0.03.
    for region in ("Europe", "South Asia", DIRTY_AIR):
        assert tested[region].within > 0.82, (region, tested[region])


def test_better_evidence_gives_a_narrower_range(evidence: Evidence) -> None:
    width = {kind: evidence.formulas[kind].tested["Europe"].width for kind in KINDS}
    assert width["monitors"] < width["both"] < width["model"]


def test_correction_brings_sensors_closer(evidence: Evidence) -> None:
    europe = evidence.formulas["sensors"].tested["Europe"]
    assert europe.raw_error > 0.35
    assert europe.error < 0.25


def test_an_official_value_is_shown_as_it_is(evidence: Evidence) -> None:
    result = judge(evidence, "monitors", 52.5, 13.4, {"monitors": 17.3})
    assert result["value"] == 17.3
    assert result["low"] < 17.3 < result["high"]


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("level", [0.0, 3.0, 39.9, 40.0, 900.0])
def test_a_range_is_never_upside_down(evidence: Evidence, kind: Kind, level: float) -> None:
    row = {"monitors": level, "sensors": level, "model": level, "sensor_community": 1, "count": 1}
    for lat, lon in ((52.5, 13.4), (34.0, 71.6), (-1.3, 36.8)):
        result = judge(evidence, kind, lat, lon, row)
        assert 0 <= result["low"] <= result["value"] <= result["high"] <= 1000


def test_dirtier_evidence_means_a_higher_value(evidence: Evidence) -> None:
    for kind in KINDS:
        rows = [
            dict.fromkeys(COLUMNS[kind], level) | {"sensor_community": 0, "count": 3}
            for level in (2.0, 10.0, 30.0, 45.0, 150.0)
        ]
        values = [judge(evidence, kind, 34.0, 71.6, row)["value"] for row in rows]
        assert values == sorted(values)


def test_a_region_with_few_cities_is_judged_like_elsewhere(evidence: Evidence) -> None:
    row = {"monitors": 9.0}
    sydney = judge(evidence, "monitors", -33.9, 151.2, row)
    nairobi = judge(evidence, "monitors", -1.3, 36.8, row)
    assert sydney == nairobi


@pytest.mark.parametrize(
    ("place", "lat", "lon", "region"),
    [
        ("Peshawar", 34.01, 71.58, "South Asia"),
        ("Colombo", 6.93, 79.85, "South Asia"),
        ("Istanbul", 41.01, 28.95, "Europe"),
        ("Reykjavik", 64.14, -21.94, "Europe"),
        ("Taipei", 25.05, 121.53, "East Asia"),
        ("Kaohsiung", 22.62, 120.31, "East Asia"),
        ("Bangkok", 13.75, 100.5, "Southeast Asia"),
        ("Jakarta", -6.2, 106.8, "Southeast Asia"),
        ("Mexico City", 19.43, -99.13, "North America"),
        ("Bogotá", 4.61, -74.08, "South America"),
        ("Auckland", -36.85, 174.76, "Oceania"),
        ("Cairo", 30.06, 31.25, ELSEWHERE),
        ("Tehran", 35.69, 51.42, ELSEWHERE),
    ],
)
def test_places_are_in_the_region_people_expect(
    place: str, lat: float, lon: float, region: str
) -> None:
    assert region_of(lat, lon) == region, place
