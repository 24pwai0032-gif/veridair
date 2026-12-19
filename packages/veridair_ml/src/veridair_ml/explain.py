"""Which inputs a model relies on."""

from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd
from sklearn.inspection import permutation_importance
from sklearn.pipeline import Pipeline

from .classify import SEED


def shap_importance(model: Any, x: pd.DataFrame, top: int = 10, sample: int = 500) -> pd.Series:
    """Mean absolute SHAP value per feature, in the unit of the prediction, largest first.

    Works for tree models, and for a scaled linear pipeline, where the values are exact.
    """
    rows = x.sample(min(sample, len(x)), random_state=SEED)
    if isinstance(model, Pipeline):
        # For a linear model on centred inputs, SHAP is coefficient times (input - mean).
        contributions = model[:-1].transform(rows) * model[-1].coef_
        values = np.abs(np.asarray(contributions)).mean(axis=0)
    else:
        import shap  # slow to import, and only needed here

        raw = np.abs(np.asarray(shap.TreeExplainer(model).shap_values(rows)))
        # Classifiers add a class axis. Average over everything except the features.
        axis = next(i for i, n in enumerate(raw.shape) if n == x.shape[1] and i > 0)
        values = raw.mean(axis=tuple(i for i in range(raw.ndim) if i != axis))
    return pd.Series(values, index=x.columns).nlargest(top)


def permutation(model: Any, x: pd.DataFrame, y: pd.Series, top: int = 10) -> pd.Series:
    """Drop in macro-F1 when one feature is shuffled. Used for K-NN, which has no SHAP shortcut."""
    result = permutation_importance(
        model, x, y.astype(str), scoring="f1_macro", n_repeats=3, random_state=SEED
    )
    return pd.Series(result.importances_mean, index=x.columns).nlargest(top)
