from __future__ import annotations

import matplotlib as mpl
import pandas as pd

from veridair_ml import classify as c
from veridair_ml.cleaning import clean
from veridair_ml.experiment import run_experiment
from veridair_ml.features import build_features

mpl.use("Agg")


def test_experiment_and_every_figure(hourly: pd.DataFrame) -> None:
    from veridair_ml import plots

    data = clean(hourly, no_interpolation=["no2_gt"]).data
    x, y = build_features(data, ["s1", "s2"], ["temp_c"]), c.epa_bands(data["no2_gt"])
    split = c.chronological_split(x.index, "2024-01-25", "2024-02-01")
    result = run_experiment(x, y, split, first_month="2024-02", k_grid=(3, 9), rounds=(20,))

    scores = result.scores()["macro_f1"]
    assert scores["K-NN"] > scores["Always the most common class"]
    assert result.knn_params["k"] in (3, 9)

    shares = pd.DataFrame({"Train": y.value_counts(normalize=True)}).T[c.LABELS]
    figures = [
        plots.class_mix({"A": shares, "B": shares}),
        plots.k_curve({"A": result.tuning}),
        plots.confusion({"A": result.reports["K-NN"]}),
        plots.monthly_lines({"A": result.monthly}, [("retrained", "Retrained")], "Macro-F1"),
    ]
    for figure in figures:
        figure.canvas.draw()


def test_calibration_figures() -> None:
    from veridair_ml import plots

    index = pd.date_range("2024-01-01", periods=72, freq="h")
    frame = pd.DataFrame(
        {"reference": 5.0, "value": 5.5, "baseline": 7.0, "lo": 4.0, "hi": 7.0}, index
    )
    months = pd.DataFrame({"A": [1.0, 2.0], "B": [2.0, 1.0]}, index=["2024-01", "2024-02"])
    for figure in (
        plots.before_after(frame, "ppb"),
        plots.importance({"A": pd.Series({"x": 1.0, "y": 2.0})}, "ppb"),
        plots.lines_with_limit({"A": (months, 1.5)}, "Limit"),
        plots.interval_band(frame, "ppb", "One week"),
    ):
        figure.canvas.draw()
