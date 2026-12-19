"""Metrics shared by the notebooks, the worker and the API."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import numpy as np
import pandas as pd
from numpy.typing import ArrayLike
from pydantic import BaseModel
from sklearn.metrics import (
    confusion_matrix,
    mean_absolute_error,
    mean_squared_error,
    precision_recall_fscore_support,
    r2_score,
)


class ClassScore(BaseModel):
    precision: float
    recall: float
    f1: float
    support: int


class ClassificationReport(BaseModel):
    labels: list[str]
    n: int
    accuracy: float
    balanced_accuracy: float
    macro_f1: float
    per_class: dict[str, ClassScore]
    confusion: list[list[int]]  # rows = actual, columns = predicted

    def confusion_frame(self, normalize: bool = False) -> pd.DataFrame:
        counts = np.array(self.confusion, dtype=float)
        if normalize:
            counts = counts / np.maximum(counts.sum(axis=1, keepdims=True), 1)
        return pd.DataFrame(
            counts if normalize else counts.astype(int),
            index=pd.Index(self.labels, name="actual"),
            columns=pd.Index(self.labels, name="predicted"),
        )


def classification_report(
    y_true: ArrayLike, y_pred: ArrayLike, labels: Sequence[str]
) -> ClassificationReport:
    """Macro-F1 averages over the classes that occur in ``y_true``.

    A class with no actual examples has no defined recall, so it is left out of the average rather
    than scored as zero. Predicting it still costs recall in the classes that do occur.
    """
    actual, predicted = np.asarray(y_true, dtype=object), np.asarray(y_pred, dtype=object)
    precision, recall, f1, support = precision_recall_fscore_support(
        actual, predicted, labels=list(labels), zero_division=0.0
    )
    present = support > 0
    return ClassificationReport(
        labels=list(labels),
        n=len(actual),
        accuracy=float((actual == predicted).mean()),
        balanced_accuracy=float(recall[present].mean()),
        macro_f1=float(f1[present].mean()),
        per_class={
            label: ClassScore(
                precision=float(precision[i]),
                recall=float(recall[i]),
                f1=float(f1[i]),
                support=int(support[i]),
            )
            for i, label in enumerate(labels)
        },
        confusion=confusion_matrix(actual, predicted, labels=list(labels)).tolist(),
    )


def regression_metrics(y_true: ArrayLike, y_pred: ArrayLike) -> dict[str, float]:
    actual, predicted = np.asarray(y_true, dtype=float), np.asarray(y_pred, dtype=float)
    return {
        "rmse": float(np.sqrt(mean_squared_error(actual, predicted))),
        "mae": float(mean_absolute_error(actual, predicted)),
        "r2": float(r2_score(actual, predicted)),
        "bias": float((predicted - actual).mean()),
        "n": len(actual),
    }


def score_table(reports: dict[str, ClassificationReport]) -> pd.DataFrame:
    rows: dict[str, dict[str, Any]] = {}
    for name, report in reports.items():
        rows[name] = {
            "macro_f1": report.macro_f1,
            "balanced_accuracy": report.balanced_accuracy,
            "accuracy": report.accuracy,
            **{f"f1_{label}": report.per_class[label].f1 for label in report.labels},
        }
    return pd.DataFrame(rows).T.round(3)
