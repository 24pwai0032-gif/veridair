"""Optional MLflow logging. With no tracking URI, runs are simply not logged."""

from __future__ import annotations

import hashlib
import math
import os
from typing import Any

import pandas as pd


def data_hash(frame: pd.DataFrame) -> str:
    """Short fingerprint of the exact rows a model learned from."""
    values = pd.util.hash_pandas_object(frame, index=True).to_numpy()
    return hashlib.sha256(values.tobytes()).hexdigest()[:16]


def log_run(
    experiment: str,
    name: str,
    *,
    params: dict[str, Any],
    metrics: dict[str, float],
    card: dict[str, Any],
    uri: str | None = None,
) -> str | None:
    """Log one training run and return its id, or None when tracking is off."""
    uri = uri or os.environ.get("MLFLOW_TRACKING_URI")
    if not uri:
        return None
    import mlflow

    mlflow.set_tracking_uri(uri)
    mlflow.set_experiment(experiment)
    with mlflow.start_run(run_name=name) as run:
        mlflow.log_params(params)
        mlflow.log_metrics({k: v for k, v in metrics.items() if math.isfinite(v)})
        mlflow.set_tag("model_card", str(card.get("data_hash", "")))
        mlflow.log_dict(card, "model_card.json")
        return str(run.info.run_id)
