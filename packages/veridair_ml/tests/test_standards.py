from __future__ import annotations

import numpy as np
import pandas as pd
import pytest
from pydantic import ValidationError

from veridair_ml.standards import (
    Standard,
    categorize,
    convert,
    exceeds,
    list_standards,
    load_standard,
    map_categories,
)

EPA = load_standard("us_epa_2024")


@pytest.mark.parametrize("code", list_standards())
def test_every_config_is_sourced_and_consistent(code: str) -> None:
    standard = load_standard(code)  # contiguity and ordering are checked on load
    assert standard.code == code
    assert standard.source_url.scheme == "https"
    assert not standard.verified or standard.verified_on


def test_expected_standards_ship() -> None:
    assert list_standards() == ["course_3band", "us_epa_2024", "who_aqg_2021"]


@pytest.mark.parametrize(
    ("pollutant", "value", "category", "index"),
    [
        ("pm25", 9.0, "good", 50),
        ("pm25", 9.09, "good", 50),  # truncated to 9.0, not rounded to 9.1
        ("pm25", 9.1, "moderate", 51),
        ("pm25", 35.9, "usg", 102),  # worked example in EPA-403/B-26-003
        ("pm25", 325.4, "hazardous", 500),
        ("no2", 53.99, "good", 50),
        ("no2", 54, "moderate", 51),
        ("no2", 101, "usg", 101),
        ("no2", 2049, "hazardous", 500),
        ("co", 8.4, "moderate", 90),
        ("co", 0, "good", 0),
    ],
)
def test_epa_index(pollutant: str, value: float, category: str, index: int) -> None:
    row = categorize([value], EPA, pollutant).iloc[0]
    assert (row["category"], row["index"]) == (category, index)


def test_missing_and_negative_values_get_no_category() -> None:
    out = categorize([np.nan, -1.0, np.inf], EPA, "pm25")
    assert out["category"].isna().all()
    assert out["index"].isna().all()


def test_above_the_top_band_stays_hazardous_and_extrapolates() -> None:
    row = categorize([400.0], EPA, "pm25").iloc[0]
    assert row["category"] == "hazardous"
    assert row["index"] > 500


def test_index_never_decreases_with_concentration() -> None:
    for pollutant, top in (("pm25", 400), ("no2", 2500), ("co", 60)):
        assert categorize(np.linspace(0, top, 5000), EPA, pollutant)[
            "index"
        ].is_monotonic_increasing


def test_series_index_is_kept() -> None:
    values = pd.Series([1.0, 60.0], index=[10, 20])
    assert list(categorize(values, EPA, "pm25").index) == [10, 20]


def test_course_bands_collapse_epa_categories() -> None:
    cats = categorize([10, 60, 150, 700], EPA, "no2")["category"]
    assert list(map_categories(cats, load_standard("course_3band"), EPA.code)) == [
        "low",
        "medium",
        "high",
        "high",
    ]


def test_who_exceedance_is_strictly_above_and_keeps_missing() -> None:
    result = exceeds(pd.Series([15.0, 15.1, np.nan]), load_standard("who_aqg_2021"), "pm25", "24h")
    assert list(result[:2]) == [False, True]
    assert result.isna().iloc[2]


def test_unknown_names_are_errors() -> None:
    with pytest.raises(KeyError):
        load_standard("eu_eaqi")
    with pytest.raises(KeyError):
        categorize([1.0], EPA, "o3")
    with pytest.raises(KeyError):
        exceeds(pd.Series([1.0]), load_standard("who_aqg_2021"), "pm25", "1h")
    with pytest.raises(KeyError):
        map_categories(pd.Series(["good"]), load_standard("course_3band"), "uk_daqi")


def _index_config(**change: object) -> dict[str, object]:
    config = {
        "code": "x",
        "name": "X",
        "kind": "index",
        "version": "1",
        "source_url": "https://example.org",
        "verified": False,
        "categories": [{"code": "a", "label": "A", "color": "#000000"}],
        "pollutants": {
            "pm25": {
                "unit": "ug/m3",
                "averaging": "24h",
                "decimals": 0,
                "breakpoints": [[0, 10, 0, 50, "a"], [11, 20, 51, 100, "a"]],
            }
        },
    }
    return config | change


def test_bad_configs_do_not_load() -> None:
    Standard.model_validate(_index_config())
    gap = _index_config()
    gap["pollutants"]["pm25"]["breakpoints"][1][0] = 13  # type: ignore[index]
    falling = _index_config()
    falling["pollutants"]["pm25"]["breakpoints"][1][1] = 5  # type: ignore[index]
    undeclared = _index_config()
    undeclared["pollutants"]["pm25"]["breakpoints"][1][4] = "b"  # type: ignore[index]
    no_source = _index_config()
    del no_source["source_url"]
    for bad in (gap, falling, undeclared, no_source, _index_config(pollutants={})):
        with pytest.raises(ValidationError):
            Standard.model_validate(bad)


def test_unit_conversion() -> None:
    assert convert([1.0], "no2", "ug/m3", "ppb")[0] == pytest.approx(0.5314, abs=1e-4)
    assert convert([1.0], "co", "mg/m3", "ppm")[0] == pytest.approx(0.873, abs=1e-3)
    assert convert([2.0], "pm25", "mg/m3", "ug/m3")[0] == 2000
    there = convert([40.0], "o3", "ppb", "ug/m3")
    assert convert(there, "o3", "ug/m3", "ppb")[0] == pytest.approx(40.0)
    with pytest.raises(ValueError, match="molar mass"):
        convert([1.0], "pm25", "ug/m3", "ppb")
    with pytest.raises(ValueError, match="Unknown unit"):
        convert([1.0], "no2", "ug/m3", "grains")
