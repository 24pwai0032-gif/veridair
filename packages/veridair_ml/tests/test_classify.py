from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from veridair_ml import classify as c
from veridair_ml.cleaning import clean
from veridair_ml.evaluate import classification_report, regression_metrics, score_table
from veridair_ml.features import LeakageError, build_features
from veridair_ml.io import uci

SIGNALS = ["s1", "s2"]


@pytest.fixture
def xy(hourly: pd.DataFrame) -> tuple[pd.DataFrame, pd.Series]:
    data = clean(hourly, no_interpolation=["no2_gt"]).data
    return build_features(data, SIGNALS, ["temp_c"]), c.epa_bands(data["no2_gt"])


@pytest.mark.parametrize("column", ["no2_gt", "co_gt", "CO(GT)"])
def test_reference_columns_cannot_be_features(hourly: pd.DataFrame, column: str) -> None:
    frame = hourly.assign(**{column: 1.0})
    with pytest.raises(LeakageError):
        build_features(frame, [*SIGNALS, column])


def test_features_never_look_ahead(hourly: pd.DataFrame) -> None:
    full = build_features(hourly, SIGNALS, ["temp_c"])
    early = build_features(hourly.iloc[:200].asfreq("h"), SIGNALS, ["temp_c"])
    pd.testing.assert_frame_equal(full.iloc[:200], early)


def test_split_is_chronological(hourly: pd.DataFrame) -> None:
    split = c.chronological_split(hourly.index, "2024-01-25", "2024-02-01")
    assert split.train.max() < split.val.min() <= split.val.max() < split.test.min()
    assert len(split.train) + len(split.val) + len(split.test) == len(hourly)
    with pytest.raises(ValueError, match="chronological"):
        c.Split(split.val, split.train, split.test)
    with pytest.raises(ValueError, match="needs rows"):
        c.chronological_split(hourly.index, "2030-01-01", "2031-01-01")


def test_training_on_later_rows_is_refused(xy: tuple[pd.DataFrame, pd.Series]) -> None:
    x, y = xy
    with pytest.raises(ValueError, match="before"):
        c.fit_and_report(c.knn_pipeline(3), x, y, x.index[500:], x.index[:500])


def test_epa_bands_convert_then_truncate() -> None:
    # 101.5 µg/m³ is 53.94 ppb, which truncates to 53 and is still Low.
    assert list(c.epa_bands(pd.Series([50.0, 101.5, 102.0, 189.0, 191.0]))) == [
        "low",
        "low",
        "medium",
        "medium",
        "high",
    ]


def test_only_hourly_standards_can_band_hours() -> None:
    with pytest.raises(ValueError, match="tertiles"):
        c.bands_from_standard(pd.Series([10.0]), "pm25", "ug/m3")


def test_tertiles_are_learned_from_training_values_only() -> None:
    bands = c.TertileBands.fit(pd.Series(np.arange(1, 301, dtype=float)))
    assert bands.lower == pytest.approx(100.67, abs=0.1)
    assert list(bands.transform(pd.Series([1.0, 150.0, 9999.0]))) == ["low", "medium", "high"]


def test_tuning_and_models_beat_the_baseline(xy: tuple[pd.DataFrame, pd.Series]) -> None:
    x, y = xy
    split = c.chronological_split(x.index, "2024-01-25", "2024-02-01")
    parts = (x.loc[split.train], y.loc[split.train], x.loc[split.val], y.loc[split.val])
    best = c.tune_knn(*parts, k_grid=(3, 9, 15)).iloc[0]
    rounds = c.tune_lgbm_rounds(*parts, rounds=(20, 40))
    models = {
        "knn": c.knn_pipeline(int(best.k), best.weights, int(best.p)),
        "lgbm": c.lgbm_classifier(int(rounds.n_estimators[0])),
    }
    reports = {"majority": c.majority_baseline(y, split.train_val, split.test)}
    for name, model in models.items():
        reports[name], predicted = c.fit_and_report(model, x, y, split.train_val, split.test)
        assert predicted.index.equals(split.test)
        assert reports[name].macro_f1 > reports["majority"].macro_f1 + 0.3
    assert list(score_table(reports).index) == ["majority", "knn", "lgbm"]


def test_fast_k_sweep_matches_a_fresh_fit(xy: tuple[pd.DataFrame, pd.Series]) -> None:
    x, y = xy
    split = c.chronological_split(x.index, "2024-01-25", "2024-02-01")
    table = c.tune_knn(
        x.loc[split.train], y.loc[split.train], x.loc[split.val], y.loc[split.val], k_grid=(3, 15)
    )
    for row in table.itertuples():
        fresh, _ = c.fit_and_report(
            c.knn_pipeline(row.k, row.weights, row.p), x, y, split.train, split.val
        )
        assert fresh.macro_f1 == pytest.approx(row.macro_f1)


def test_retraining_comparison_and_cross_validation(xy: tuple[pd.DataFrame, pd.Series]) -> None:
    x, y = xy
    monthly, overall = c.compare_retraining(lambda: c.knn_pipeline(5), x, y, "2024-02")
    assert monthly["month"].tolist() == ["2024-02"]
    assert overall["frozen"].macro_f1 == overall["retrained"].macro_f1
    folds = c.cross_validate(lambda: c.knn_pipeline(5), x, y, n_splits=3)
    assert folds["n_train"].is_monotonic_increasing


def test_macro_f1_skips_classes_that_never_occur() -> None:
    report = classification_report(["low", "low", "medium"], ["low", "low", "high"], c.LABELS)
    assert report.macro_f1 == pytest.approx(0.5)
    assert report.confusion_frame().loc["medium", "high"] == 1
    assert report.confusion_frame(normalize=True).loc["low", "low"] == 1.0


def test_regression_metrics() -> None:
    metrics = regression_metrics([1.0, 2.0, 3.0], [2.0, 3.0, 4.0])
    assert (metrics["rmse"], metrics["bias"], metrics["n"]) == (1.0, 1.0, 3)


def test_parse_handles_decimal_commas_and_blank_tail() -> None:
    header = ";".join(["Date", "Time", *uci.COLUMNS]) + ";;"
    row = "10/03/2004;18.00.00;2,6;1360;150;11,9;1046;166;1056;113;1692;1268;13,6;48,9;0,7578;;"
    frame = uci.parse(f"{header}\n{row}\n{';' * 16}\n".encode())
    assert len(frame) == 1
    assert frame.loc["2004-03-10 18:00", "co_gt"].item() == 2.6


def test_changed_download_is_rejected(tmp_path) -> None:  # type: ignore[no-untyped-def]
    (tmp_path / "uci_air_quality.zip").write_bytes(b"not the dataset")
    with pytest.raises(ValueError, match="expected UCI file"):
        uci.download(tmp_path)


@pytest.mark.uci
def test_real_dataset_facts(uci_raw: pd.DataFrame) -> None:
    assert uci_raw.shape == (9357, 13)
    assert str(uci_raw.index.max()) == "2005-04-04 14:00:00"
    result = clean(uci_raw, no_interpolation=[x for x in uci_raw if x.endswith("_gt")])
    assert set(result.dropped) == {"nmhc_gt"}
    assert not (result.data == uci.SENTINEL).any().any()
