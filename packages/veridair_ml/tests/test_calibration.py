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
