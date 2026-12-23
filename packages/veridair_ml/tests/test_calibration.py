from __future__ import annotations

from itertools import pairwise

import numpy as np
import pandas as pd
import pytest

from veridair_ml import calibrate as c
from veridair_ml.features import LeakageError
from veridair_ml.standards import check_targets, load_standard
from veridair_ml.tracking import data_hash, log_run
from veridair_ml.uncertainty import (
    ConformalSets,
    confidence_label,
    interval_quality,
    possible_categories,
)

CONFIG = c.CalibrationConfig("no2", "ug/m3", "s1", ["s1", "s2"], ["temp_c"])


@pytest.fixture(scope="module")
def network() -> pd.DataFrame:
    """Two months of a sensor whose reading bends with temperature."""
    rng = np.random.default_rng(7)
    index = pd.date_range("2024-01-01", periods=24 * 60, freq="h")
    temp = 15 + 10 * np.sin(2 * np.pi * index.hour / 24) + rng.normal(0, 1, len(index))
    no2 = np.clip(
        60 + 25 * np.cos(2 * np.pi * index.hour / 12) + rng.normal(0, 8, len(index)), 1, None
    )
    s1 = 400 + 5 * no2 + 12 * temp + rng.normal(0, 15, len(index))
    s2 = 900 - 2 * no2 + 0.4 * (temp - 15) ** 2 + rng.normal(0, 15, len(index))
    return pd.DataFrame({"s1": s1, "s2": s2, "temp_c": temp, "no2_gt": no2}, index=index)


@pytest.fixture(scope="module")
def result(network: pd.DataFrame) -> c.CalibrationResult:
    return c.fit_calibration(network, network["no2_gt"], CONFIG)


def test_calibration_beats_the_one_signal_fit(result: c.CalibrationResult) -> None:
    card = result.card
    assert card.metrics["rmse"] < 0.8 * card.baseline_metrics["rmse"]
    assert card.algorithm == min(card.validation_rmse, key=lambda k: card.validation_rmse[k])
    assert set(card.top_features) <= set(card.features)
    assert card.model_dump_json()


def test_coverage_is_close_to_target_without_drift(result: c.CalibrationResult) -> None:
    assert result.card.uncertainty["coverage"] == pytest.approx(0.9, abs=0.05)


def test_periods_are_in_order_and_do_not_overlap(result: c.CalibrationResult) -> None:
    windows = list(result.card.windows.values())
    assert list(result.card.windows) == ["train", "validation", "conformalization", "test"]
    for earlier, later in pairwise(windows):
        assert earlier[0] <= earlier[1] < later[0]


def test_prediction_skips_incomplete_hours(
    result: c.CalibrationResult, network: pd.DataFrame
) -> None:
    recent = network.tail(48).drop(columns="no2_gt").asfreq("h")
    recent.iloc[3, 0] = np.nan
    out = result.predict(recent)
    assert out.index.equals(recent.index)
    assert out.iloc[3].isna().all()
    rest = out.dropna()
    assert len(rest) == 47
    assert ((rest["lo"] <= rest["value"]) & (rest["value"] <= rest["hi"])).all()
    assert (rest["lo"] >= 0).all()


@pytest.fixture(scope="module")
def smoke() -> pd.DataFrame:
    """Two mild months, then a week of smoke. The sensor reads well, apart from a little humidity.

    Real sensors in Hampton, Virginia met this in July 2026: 25 µg/m³ at most while they were
    calibrated, then 100.
    """
    rng = np.random.default_rng(3)
    index = pd.date_range("2026-05-01", periods=24 * 67, freq="h")
    day = 2 * np.pi * index.hour.to_numpy() / 24
    truth = 8 + 4 * np.sin(day) + rng.gamma(2, 1.5, len(index))
    truth[24 * 60 :] += 80
    humidity = 60 + 20 * np.cos(day) + rng.normal(0, 3, len(index))
    sensor = truth * (0.8 + 0.002 * humidity) - 2 + rng.normal(0, 0.8, len(index))
    return pd.DataFrame({"pm": sensor, "rh_pct": humidity, "truth": truth}, index=index)


@pytest.mark.parametrize("algorithm", c.CANDIDATES)
def test_a_calibration_from_mild_days_still_reads_a_smoky_week(
    smoke: pd.DataFrame, algorithm: str
) -> None:
    config = c.CalibrationConfig(
        "pm25", "ug/m3", "pm", ["pm"], ["rh_pct"], same_unit=True, candidates=[algorithm],
        starts=("2026-06-01", "2026-06-15", "2026-06-30"),
    )  # fmt: skip
    result = c.fit_calibration(smoke, smoke["truth"], config)
    card = result.card
    assert card.learned_range is not None
    assert card.learned_range[1] < 20
    assert card.sensor_metrics is not None
    assert card.metrics["rmse"] < card.sensor_metrics["rmse"] < 12
    assert card.uncertainty["coverage"] > 0.85

    calm = result.predict(smoke[["pm", "rh_pct"]].iloc[24 * 50 : 24 * 52])
    smoky = result.predict(smoke[["pm", "rh_pct"]].iloc[-48:])
    width = [float((part["hi"] - part["lo"]).mean()) for part in (calm, smoky)]
    assert width[1] > 2 * width[0]  # it is less sure about what it has never seen


@pytest.mark.parametrize(("pollutant", "grows"), [("pm25", True), ("no2", False)])
def test_a_particle_sensors_range_grows_with_the_level(pollutant: str, grows: bool) -> None:
    """Here every error is a share of the level. A gas keeps one width, which suits its sensors."""
    rng = np.random.default_rng(11)
    index = pd.date_range("2026-01-01", periods=24 * 150, freq="h")
    truth = pd.Series(rng.lognormal(np.log(12), 0.7, len(index)), index)
    network = pd.DataFrame({"s": truth * (1 + rng.normal(0, 0.15, len(index)))})
    config = c.CalibrationConfig(pollutant, "ug/m3", "s", ["s"], same_unit=True)
    result = c.fit_calibration(network, truth, config)
    test, card = result.test, result.card
    inside = test["reference"].between(test["lo"], test["hi"])
    width = test["hi"] - test["lo"]
    clean, dirty = test["value"] < 8, test["value"] > 25
    assert inside.mean() == pytest.approx(0.9, abs=0.05)
    assert (card.expected_error()[1] is not None) is grows
    assert bool(width[dirty].mean() > 2.5 * width[clean].mean()) is grows
    assert bool(inside[dirty].mean() > 0.8) is grows


def test_a_signal_in_volts_is_continued_too() -> None:
    """Here 1 µg/m³ is 5 mV downwards, so following the signal means turning it round."""
    rng = np.random.default_rng(5)
    truth = pd.Series(np.r_[rng.uniform(5, 25, 1000), 60.0])
    x = pd.DataFrame({"mv": 900 - 5 * truth + rng.normal(0, 4, 1001)})
    model = c.BoundedModel(c.CANDIDATES["LightGBM"](), "mv", ["mv"])
    model.fit(x[:1000], truth[:1000])
    assert model.predict(x[1000:])[0] == pytest.approx(60, abs=4)
    assert model.predict(x[1000:].to_numpy())[0] == model.predict(x[1000:])[0]
    assert model.beyond(x[:1000]).any()
    assert not model.beyond(pd.DataFrame({"mv": [820.0]})).any()


@pytest.mark.parametrize(("pollutant", "falls_by"), [("pm25", 10), ("no2", 0)])
def test_only_a_particle_sensor_is_followed_into_cleaner_air(
    pollutant: str, falls_by: float
) -> None:
    """When a gas sensor reads lower than ever before, it is usually the sensor that has faded."""
    rng = np.random.default_rng(5)
    truth = pd.Series(rng.uniform(20, 60, 1000))
    seen = pd.DataFrame({"s": truth + rng.normal(0, 1, 1000)})
    config = c.CalibrationConfig(pollutant, "ug/m3", "s", ["s"])
    model = c._bounded("LightGBM", config).fit(seen, truth)
    cleanest, cleaner = model.predict(pd.DataFrame({"s": [model.low_["s"], model.low_["s"] - 10]}))
    assert cleanest - cleaner == pytest.approx(falls_by, abs=1)
    dirtiest, dirtier = model.predict(
        pd.DataFrame({"s": [model.high_["s"], model.high_["s"] + 10]})
    )
    assert dirtier - dirtiest == pytest.approx(10, abs=1)


def test_progress_is_reported_in_order(network: pd.DataFrame) -> None:
    seen: list[tuple[str, float]] = []
    config = c.CalibrationConfig("no2", "ug/m3", "s1", ["s1"], candidates=["Linear"])
    card = c.fit_calibration(
        network, network["no2_gt"], config, lambda stage, share: seen.append((stage, share))
    ).card
    stages = [stage for stage, _ in seen]
    assert stages == ["Prepare", "Train", "Validate", "Conformalize", "Score", "Done"]
    assert [share for _, share in seen] == sorted(share for _, share in seen)
    assert next(iter(card.top_features)) == "s1"


def test_too_little_data_and_leaks_are_refused(network: pd.DataFrame) -> None:
    with pytest.raises(c.NotEnoughDataError, match="at least"):
        c.fit_calibration(network[:200].asfreq("h"), network["no2_gt"], CONFIG)
    late = c.CalibrationConfig(
        "no2", "ug/m3", "s1", ["s1"], starts=("2024-02-01", "2024-02-28", "2024-02-29")
    )
    with pytest.raises(c.NotEnoughDataError, match="conformalization"):
        c.fit_calibration(network, network["no2_gt"], late)
    with pytest.raises(LeakageError):
        c.fit_calibration(
            network, network["no2_gt"], c.CalibrationConfig("no2", "ug/m3", "s1", ["no2_gt"])
        )


@pytest.mark.parametrize(
    ("moved", "message"), [(1, "1 hour late: .* moved 1 hour back"), (-5, "5 hours early")]
)
def test_clocks_that_differ_are_noticed(network: pd.DataFrame, moved: int, message: str) -> None:
    reference = network["no2_gt"]
    assert c.hours_late(network["s1"], reference) == 0
    assert c.hours_late(network["s2"], reference) == 0  # it falls when the pollution rises
    with pytest.raises(c.ClocksDifferError, match=message):
        c.fit_calibration(network, reference.shift(freq=f"{moved}h"), CONFIG)


def test_a_reference_that_never_moves_says_nothing_about_clocks(network: pd.DataFrame) -> None:
    assert c.hours_late(network["s1"], network["no2_gt"] * 0 + 10) == 0


def test_rolling_calibration_only_predicts_later_months(network: pd.DataFrame) -> None:
    out = c.rolling_calibration(network, network["no2_gt"], CONFIG, "Linear", "2024-02")
    assert str(out.index.min().to_period("M")) == "2024-02"
    assert interval_quality(out["reference"], out)["coverage"] > 0.8


def test_epa_targets() -> None:
    index = pd.date_range("2024-01-01", periods=24 * 20, freq="h")
    truth = pd.Series(np.random.default_rng(1).uniform(5, 80, len(index)), index=index)
    good = check_targets(truth, truth * 1.05, "no2", "ppb")
    assert good is not None
    assert good["passed"]
    bad = check_targets(truth, truth * 0.4, "no2", "ppb")
    assert bad is not None
    assert not bad["checks"]["slope"]["passed"]
    daily = check_targets(truth, truth, "pm25", "ug/m3")
    assert daily is not None
    assert daily["n"] == 20
    assert check_targets(truth, truth, "no2", "raw") is None
    assert check_targets(truth * 0 + 8, truth, "no2", "ppb") is None  # a stuck reference
    assert check_targets(truth[:5], truth[:5], "no2", "ppb") is None


def test_possible_categories_and_confidence() -> None:
    epa = load_standard("us_epa_2024")
    sets = possible_categories([5, 8, -3, np.nan], [6, 40, 1, 9], epa, "pm25")
    assert sets == [["good"], ["good", "moderate", "usg"], ["good"], []]
    assert [confidence_label(len(s)) for s in sets[:2]] == ["high", "low"]
    assert confidence_label(2) == "medium"


def test_conformal_category_sets(network: pd.DataFrame) -> None:
    from veridair_ml.classify import epa_bands, knn_pipeline

    x, y = network[["s1", "s2", "temp_c"]], epa_bands(network["no2_gt"])
    model = knn_pipeline(15).fit(x[:800], y[:800].astype(str))
    sets = ConformalSets.fit(model, x[800:1100], y[800:1100]).predict(x[1100:])
    quality = ConformalSets.quality(y[1100:].astype(str), sets)
    assert quality["coverage"] > 0.85
    assert 1 <= quality["mean_set_size"] <= 3
    assert sets.any(axis=1).all()


def test_tracking_logs_only_when_configured(tmp_path, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.delenv("MLFLOW_TRACKING_URI", raising=False)
    run = {"params": {"k": 3}, "metrics": {"rmse": 1.0, "r2": float("nan")}, "card": {"a": 1}}
    assert log_run("test", "run", **run) is None
    uri = f"sqlite:///{(tmp_path / 'mlflow.db').as_posix()}"
    monkeypatch.chdir(tmp_path)
    run_id = log_run("test", "run", **run, uri=uri)
    import mlflow

    assert mlflow.get_run(run_id).data.metrics == {"rmse": 1.0}


def test_data_hash_changes_with_the_data(network: pd.DataFrame) -> None:
    changed = network.copy()
    changed.iloc[0, 0] += 1
    assert data_hash(network) == data_hash(network.copy())
    assert data_hash(network) != data_hash(changed)
