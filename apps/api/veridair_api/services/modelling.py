"""Calibration, drift checks and classifier training, run by the worker."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Any
from uuid import UUID, uuid4

import joblib
import numpy as np
import pandas as pd
from sqlalchemy import select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from veridair_ml import classify
from veridair_ml.calibrate import (
    CalibrationConfig,
    CalibrationError,
    apply_calibration,
    fit_calibration,
)
from veridair_ml.drift import DriftEvent as Drift
from veridair_ml.drift import Level, error_drift, input_drift, rolling_error
from veridair_ml.experiment import run_experiment
from veridair_ml.features import build_features
from veridair_ml.tracking import data_hash, log_run

from ..db.models import Calibration, ClassifierRun, DriftEvent, Sensor
from ..schemas import (
    CalibrationCard,
    ClassifierResult,
    MonthlyScore,
    ScatterPoint,
    TuningRow,
)
from ..settings import get_settings
from . import readings
from .storage import LocalStore

log = logging.getLogger("veridair.modelling")
Progress = Callable[[str, float], None]
MIN_OVERLAP = 0.8
SCATTER_POINTS = 400


class JobError(Exception):
    """A failure with a message written for the user."""


async def _track(experiment: str, name: str, **run: Any) -> str | None:
    """Log the run to MLflow. A tracking server that is down must not lose a trained model."""
    uri = get_settings().mlflow_tracking_uri
    try:
        return await asyncio.to_thread(partial(log_run, experiment, name, uri=uri, **run))
    except Exception:
        log.exception("Could not log the %s run to MLflow", experiment)
        return None


async def _signals(db: AsyncSession, sensor: Sensor) -> list[Sensor]:
    """The sensor first, then the other low-cost sensors at the same site."""
    others = await db.scalars(
        select(Sensor)
        .where(
            Sensor.site_id == sensor.site_id,
            Sensor.workspace_id == sensor.workspace_id,
            Sensor.id != sensor.id,
            Sensor.is_reference.is_(False),
            Sensor.status == "active",
        )
        .order_by(Sensor.name)
    )
    return [sensor, *others]


def _wide(frame: pd.DataFrame, sensors: dict[str, UUID]) -> pd.DataFrame:
    """One column per sensor, plus the first sensor's temperature and humidity."""
    columns = {name: readings.one(frame, sensor_id)["value"] for name, sensor_id in sensors.items()}
    primary = readings.one(frame, next(iter(sensors.values())))
    wide = pd.DataFrame({**columns, "temp_c": primary["temp_c"], "rh_pct": primary["rh_pct"]})
    return wide.asfreq("h")


def _column_names(sensors: list[Sensor]) -> dict[str, UUID]:
    names: dict[str, UUID] = {}
    for sensor in sensors:
        name = sensor.name if sensor.name not in names else f"{sensor.name} ({str(sensor.id)[:4]})"
        names[name] = sensor.id
    return names


async def calibrate(
    db: AsyncSession,
    store: LocalStore,
    workspace_id: UUID,
    sensor_id: UUID,
    reference_sensor_id: UUID,
    start: datetime | None,
    end: datetime | None,
    confidence: float,
    progress: Progress,
) -> Calibration:
    """Fit, save and activate a calibration, then rewrite the sensor's calibrated history."""
    pair = {
        s.id: s
        for s in await db.scalars(
            select(Sensor).where(
                Sensor.workspace_id == workspace_id,
                Sensor.id.in_([sensor_id, reference_sensor_id]),
            )
        )
    }
    if len(pair) != 2:
        raise JobError("The sensor or its reference no longer exists")
    sensor, reference = pair[sensor_id], pair[reference_sensor_id]

    signals = _column_names(await _signals(db, sensor))
    frame = await readings.hourly(db, [*signals.values(), reference.id], start, end)
    truth = readings.one(frame, reference.id)["value"]
    wide = _wide(frame, signals)
    if wide.empty or truth.empty:
        raise JobError("The sensor and the reference have no hours in common")

    primary = next(iter(signals))
    paired = wide[primary].notna() & truth.reindex(wide.index).notna()
    if not paired.any():
        raise JobError("The sensor and the reference have no hours in common")
    overlap = wide[paired].notna().mean()
    used = {n: i for n, i in signals.items() if n == primary or overlap[n] >= MIN_OVERLAP}
    weather = [c for c in ("temp_c", "rh_pct") if overlap[c] >= MIN_OVERLAP]
    config = CalibrationConfig(
        sensor.pollutant,
        reference.unit,
        primary,
        list(used),
        weather,
        same_unit=sensor.unit == reference.unit,
        confidence=confidence,
    )
    try:
        result = await asyncio.to_thread(fit_calibration, wide, truth, config, progress)
    except CalibrationError as error:
        raise JobError(str(error)) from error

    sample = result.test.iloc[
        np.unique(np.linspace(0, len(result.test) - 1, SCATTER_POINTS).astype(int))
    ].rename(columns={"baseline": "before", "value": "after"})
    card = CalibrationCard(
        **result.card.model_dump(),
        scatter=[ScatterPoint.model_validate(r) for r in sample.to_dict("records")],
        signals=list(used),
        reference=reference.name,
    ).model_dump(mode="json")
    run_id = await _track(
        "calibration",
        sensor.name,
        params={"algorithm": result.card.algorithm, "sensor_id": str(sensor.id)},
        metrics={**result.card.metrics, **result.card.uncertainty},
        card=card,
    )

    calibration_id = uuid4()
    key = f"{workspace_id}/models/{calibration_id}.joblib"
    artefact = {"model": result.model, "config": config, "signals": used}
    await asyncio.to_thread(joblib.dump, artefact, store.new(key), compress=3)

    await readings.take_turn(db, workspace_id)
    await db.execute(
        update(Calibration)
        .where(Calibration.sensor_id == sensor.id, Calibration.status == "active")
        .values(status="superseded")
    )
    calibration = Calibration(
        id=calibration_id,
        workspace_id=workspace_id,
        sensor_id=sensor.id,
        reference_sensor_id=reference.id,
        algorithm=result.card.algorithm,
        mlflow_run_id=run_id,
        object_key=key,
        model_card=card,
        trained_from=result.card.windows["train"][0],
        trained_to=result.card.windows["conformalization"][1],
        status="active",
    )
    db.add(calibration)
    await db.flush()

    everything = await readings.hourly(db, list(used.values()), None, None)
    predicted = await asyncio.to_thread(result.predict, _wide(everything, used))
    await db.execute(
        text("DELETE FROM calibrated_readings WHERE sensor_id = :id"), {"id": sensor.id}
    )
    await readings.save_calibrated(db, sensor.id, calibration.id, predicted)
    await db.commit()
    return calibration


async def apply_active(
    db: AsyncSession, store: LocalStore, workspace_id: UUID, since: datetime
) -> int:
    """Calibrate readings that arrived after ``since``, with each sensor's active model."""
    total = 0
    since -= timedelta(hours=2)  # the next hour decides whether the last outlier was a lone spike
    await readings.take_turn(db, workspace_id)
    active = await db.scalars(
        select(Calibration).where(
            Calibration.workspace_id == workspace_id, Calibration.status == "active"
        )
    )
    for calibration in active.all():
        if not calibration.object_key or not store.exists(calibration.object_key):
            continue
        # Only files this worker wrote are loaded here. A joblib file can run code when opened.
        saved = await asyncio.to_thread(joblib.load, store.path(calibration.object_key))
        frame = await readings.hourly(db, list(saved["signals"].values()), since, None)
        wide = _wide(frame, saved["signals"])
        if wide.empty:
            continue
        predicted = await asyncio.to_thread(
            apply_calibration, saved["model"], saved["config"], wide
        )
        total += await readings.save_calibrated(
            db, calibration.sensor_id, calibration.id, predicted
        )
    await db.commit()
    return total


def _expected_error(calibration: Calibration) -> tuple[float, Level | None]:
    return CalibrationCard.model_validate(calibration.model_card).expected_error()


async def error_history(db: AsyncSession, calibration: Calibration) -> tuple[pd.Series, pd.Series]:
    """Calibrated and reference values since training ended."""
    calibrated = await readings.hourly_calibrated(
        db, [calibration.sensor_id], calibration.trained_to, None
    )
    truth = await readings.hourly(
        db, [calibration.reference_sensor_id], calibration.trained_to, None
    )
    return (
        readings.one(calibrated, calibration.sensor_id)["value"],
        readings.one(truth, calibration.reference_sensor_id)["value"],
    )


async def error_series(db: AsyncSession, calibration: Calibration) -> pd.DataFrame:
    estimate, truth = await error_history(db, calibration)
    both = pd.concat([estimate, truth], axis=1, join="inner").dropna()
    if both.empty:
        return pd.DataFrame(columns=["rmse", "threshold", "alert"])
    daily = rolling_error(estimate, truth, *_expected_error(calibration))
    return daily.dropna(subset=["rmse"])


async def check_drift(db: AsyncSession, store: LocalStore, calibration: Calibration) -> int:
    """Compare with the reference when there is one, otherwise compare the inputs."""
    estimate, truth = await error_history(db, calibration)
    both = pd.concat([estimate, truth], axis=1, join="inner").dropna()
    found: list[Drift] = []
    if len(both) >= 24 * 5:
        found = error_drift(estimate, truth, *_expected_error(calibration))
    elif calibration.object_key and store.exists(calibration.object_key):
        signals = (await asyncio.to_thread(joblib.load, store.path(calibration.object_key)))[
            "signals"
        ]
        everything = _wide(
            await readings.hourly(db, list(signals.values()), calibration.trained_from, None),
            signals,
        )
        columns = list(signals)
        training = everything.loc[: calibration.trained_to, columns].dropna()
        recent = everything.loc[everything.index.max() - timedelta(days=14) :, columns].dropna()
        recent = recent.loc[recent.index > calibration.trained_to]
        if len(recent) >= 24 * 7 and len(training) >= 24 * 14:
            event = await asyncio.to_thread(input_drift, training, recent, columns)
            found = [event] if event else []
    for event in found:
        day = event.detected_at.replace(tzinfo=event.detected_at.tzinfo or UTC)
        if event.kind == "input_drift":  # one a day, however often the check runs
            day = day.replace(hour=0, minute=0, second=0, microsecond=0)
        await db.execute(
            insert(DriftEvent)
            .values(
                workspace_id=calibration.workspace_id,
                sensor_id=calibration.sensor_id,
                detected_at=day,
                kind=event.kind,
                score=event.score,
                threshold=event.threshold,
                details=event.details,
            )
            .on_conflict_do_nothing()
        )
    await db.commit()
    return len(found)


async def train_classifier(
    db: AsyncSession,
    workspace_id: UUID,
    job_id: UUID | None,
    target_sensor_id: UUID,
    feature_sensor_ids: list[UUID],
    bands: str,
    val_start: str,
    test_start: str,
    progress: Progress,
) -> ClassifierRun:
    """The course experiment, on any workspace's data."""
    sensors = {
        s.id: s
        for s in await db.scalars(
            select(Sensor).where(
                Sensor.workspace_id == workspace_id,
                Sensor.id.in_([target_sensor_id, *feature_sensor_ids]),
            )
        )
    }
    if len(sensors) != len({target_sensor_id, *feature_sensor_ids}):
        raise JobError("One of the chosen sensors no longer exists")
    target = sensors[target_sensor_id]
    frame = await readings.hourly(db, list(sensors), None, None)
    names = _column_names([sensors[i] for i in feature_sensor_ids])
    wide = _wide(frame, names)
    truth = readings.one(frame, target.id)["value"].reindex(wide.index)

    def run() -> dict[str, Any]:
        progress("Prepare", 0.05)
        weather = [c for c in ("temp_c", "rh_pct") if wide[c].notna().mean() >= MIN_OVERLAP]
        x_all = build_features(wide, list(names), weather)
        usable = classify.usable_rows(x_all, truth, [*names, *weather])
        x, values = x_all[usable], truth[usable]
        x.index = pd.DatetimeIndex(x.index).tz_localize(None)
        values.index = x.index
        try:
            split = classify.chronological_split(pd.DatetimeIndex(x.index), val_start, test_start)
        except ValueError as error:
            raise JobError(f"{error}. Choose dates inside the data.") from error
        if bands == "standard":
            y = classify.bands_from_standard(values, target.pollutant, target.unit)
        else:
            y = classify.TertileBands.fit(values.loc[split.train]).transform(values)
        for part in (split.train, split.val, split.test):
            if y.loc[part].nunique() < 2:
                raise JobError(
                    "One of the periods has only one category, so nothing can be learned"
                )
        progress("Train", 0.2)
        first_month = str(split.val[0].to_period("M"))
        result = run_experiment(x, y, split, first_month=first_month)
        outcome = ClassifierResult(
            bands=bands,  # type: ignore[arg-type]
            labels=classify.LABELS,
            knn_params=result.knn_params,
            lgbm_rounds=result.lgbm_rounds,
            reports=result.reports,
            tuning=[TuningRow.model_validate(r) for r in result.tuning.to_dict("records")],
            monthly=[MonthlyScore.model_validate(r) for r in result.monthly.to_dict("records")],
            hours={
                "train": len(split.train),
                "validation": len(split.val),
                "test": len(split.test),
            },
            data_hash=data_hash(x.assign(target=values)),
        )
        return outcome.model_dump(mode="json")

    outcome = await asyncio.to_thread(run)
    scores = {
        f"{n} macro F1".replace(",", ""): r["macro_f1"] for n, r in outcome["reports"].items()
    }
    run_id = await _track(
        "classifier",
        target.name,
        params={**outcome["knn_params"], "bands": bands},
        metrics=scores,
        card=outcome,
    )
    row = ClassifierRun(
        workspace_id=workspace_id,
        job_id=job_id,
        mlflow_run_id=run_id,
        target_sensor_id=target.id,
        result=outcome,
    )
    db.add(row)
    await db.commit()
    return row
