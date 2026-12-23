from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from veridair_ml.classify import knn_pipeline, lgbm_classifier
from veridair_ml.drift import Level, error_drift, input_drift, rolling_error
from veridair_ml.explain import permutation, shap_importance


@pytest.fixture
def truth() -> pd.Series:
    index = pd.date_range("2024-01-01", periods=24 * 60, freq="h")
    return pd.Series(50.0, index=index)


def _noisy(truth: pd.Series, sd: float) -> pd.Series:
    return truth + np.random.default_rng(3).normal(0, sd, len(truth))


def test_steady_sensor_raises_no_alert(truth: pd.Series) -> None:
    assert error_drift(_noisy(truth, 5), truth, validation_rmse=5) == []


def test_drift_raises_one_alert_after_three_days(truth: pd.Series) -> None:
    sensor = _noisy(truth, 5)
    sensor["2024-02-01":] += 20  # type: ignore[misc]
    events = error_drift(sensor, truth, validation_rmse=5)
    assert len(events) == 1
    day = pd.Timestamp(events[0].detected_at)
    daily = rolling_error(sensor, truth, 5)
    first_over = daily.index[daily["rmse"] > 7.5][0]
    assert day == first_over + pd.Timedelta(days=2)
    assert events[0].score > events[0].threshold == 7.5


def test_smoke_raises_the_limit_but_does_not_hide_a_fading_sensor(truth: pd.Series) -> None:
    """A particle sensor that errs by a tenth of the level, in a week of three times the smoke."""
    smoky = truth.copy()
    smoky["2024-02-01":"2024-02-08"] *= 3  # type: ignore[misc]
    healthy = smoky * (1 + np.random.default_rng(3).normal(0, 0.1, len(smoky)))
    level = Level(usual=40, then=50)
    assert error_drift(healthy, smoky, validation_rmse=5)  # the plain rule blames the sensor
    assert error_drift(healthy, smoky, 5, level) == []
    assert error_drift(healthy * 0.8, smoky, 5, level)
    limit = rolling_error(healthy, smoky, 5, level)["threshold"]
    assert limit["2024-01-20"] == pytest.approx(7.5)
    assert limit["2024-02-08"] == pytest.approx(22.5, rel=0.05)
    assert rolling_error(healthy / 9, smoky / 9, 5, level)["threshold"].min() == 7.5


def test_a_single_bad_day_is_ignored(truth: pd.Series) -> None:
    sensor = _noisy(truth, 5)
    sensor["2024-02-01 00:00":"2024-02-01 05:00"] += 15  # type: ignore[misc]
    assert error_drift(sensor, truth, validation_rmse=5) == []


def test_days_with_little_reference_data_are_not_judged(truth: pd.Series) -> None:
    sparse = truth.where(truth.index.hour == 0)
    assert rolling_error(_noisy(truth, 50), sparse, 5)["rmse"].isna().all()


def test_input_drift() -> None:
    rng = np.random.default_rng(5)
    index = pd.date_range("2024-01-01", periods=1500, freq="h")
    training = pd.DataFrame(rng.normal(0, 1, (1500, 3)), index=index, columns=list("abc"))
    later = training.index[-336:] + pd.Timedelta(days=60)
    same = pd.DataFrame(rng.normal(0, 1, (336, 3)), index=later, columns=list("abc"))
    assert input_drift(training, same, list("abc")) is None
    event = input_drift(training, same.add([2.0, 1.0, 0.0]), list("abc"))
    assert event is not None
    assert event.score == pytest.approx(2 / 3)
    assert next(iter(event.details["distance"])) == "a"


def test_importance_finds_the_useful_feature() -> None:
    rng = np.random.default_rng(0)
    x = pd.DataFrame(rng.normal(0, 1, (400, 3)), columns=["noise_1", "useful", "noise_2"])
    y = pd.cut(x["useful"], [-np.inf, -0.5, 0.5, np.inf], labels=["low", "medium", "high"])
    booster = lgbm_classifier(30).fit(x, y.astype(str))
    assert shap_importance(booster, x).index[0] == "useful"
    knn = knn_pipeline(5).fit(x, y.astype(str))
    assert permutation(knn, x, y).index[0] == "useful"
