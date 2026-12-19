"""One full K-NN vs LightGBM comparison, used by notebook 01 and by the training job."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import pandas as pd
from sklearn.pipeline import Pipeline

from . import classify as c
from .evaluate import ClassificationReport, score_table


@dataclass(frozen=True)
class Experiment:
    knn_params: dict[str, int | str]
    lgbm_rounds: int
    tuning: pd.DataFrame  # k, weights, p, scaled, macro_f1 (validation)
    cross_validation: pd.DataFrame  # expanding folds inside the training period
    reports: dict[str, ClassificationReport]  # test period
    monthly: pd.DataFrame
    monthly_overall: dict[str, ClassificationReport]

    def scores(self) -> pd.DataFrame:
        return score_table(self.reports)


def run_experiment(
    x: pd.DataFrame,
    y: pd.Series,
    split: c.Split,
    *,
    first_month: str,
    k_grid: Sequence[int] = c.K_GRID,
    rounds: Sequence[int] = (50, 100, 200, 300, 500),
) -> Experiment:
    """Tune on validation, refit on train + validation, then score the test period once."""
    parts = (x.loc[split.train], y.loc[split.train], x.loc[split.val], y.loc[split.val])
    scaled = c.tune_knn(*parts, k_grid=k_grid, scale=True)
    unscaled = c.tune_knn(*parts, k_grid=k_grid, scale=False)
    best, best_raw = scaled.iloc[0], unscaled.iloc[0]
    n_rounds = int(c.tune_lgbm_rounds(*parts, rounds=rounds)["n_estimators"].iloc[0])

    def knn() -> Pipeline:
        return c.knn_pipeline(int(best["k"]), str(best["weights"]), int(best["p"]))

    models = {
        "K-NN": (knn(), split.train_val),
        "K-NN, training months only": (knn(), split.train),
        "K-NN, unscaled": (
            c.knn_pipeline(
                int(best_raw["k"]), str(best_raw["weights"]), int(best_raw["p"]), scale=False
            ),
            split.train_val,
        ),
        "LightGBM": (c.lgbm_classifier(n_rounds), split.train_val),
    }
    reports = {"Always the most common class": c.majority_baseline(y, split.train_val, split.test)}
    for name, (model, fit_on) in models.items():
        reports[name], _ = c.fit_and_report(model, x, y, fit_on, split.test)

    monthly, overall = c.compare_retraining(knn, x, y, first_month)
    return Experiment(
        knn_params={"k": int(best["k"]), "weights": str(best["weights"]), "p": int(best["p"])},
        lgbm_rounds=n_rounds,
        tuning=pd.concat([scaled.assign(scaled=True), unscaled.assign(scaled=False)]),
        cross_validation=c.cross_validate(knn, x.loc[split.train], y.loc[split.train]),
        reports=reports,
        monthly=monthly,
        monthly_overall=overall,
    )
