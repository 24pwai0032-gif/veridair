from __future__ import annotations

from datetime import UTC, date, datetime
from uuid import UUID

from fastapi import APIRouter, HTTPException
from sqlalchemy import select

from veridair_ml.drift import ERROR_RATIO

from .. import jobs
from ..db.models import Calibration, ClassifierRun, DriftEvent, Sensor, Site
from ..deps import Ctx, Db, Editor, Queue
from ..schemas import (
    CalibrationIn,
    CalibrationOut,
    ClassifierRunOut,
    ClassifierTrainIn,
    DriftDetails,
    DriftEventOut,
    ErrorPoint,
    ErrorSeriesOut,
    JobRef,
)
from ..services import modelling, network
from .network import From, To, period

router = APIRouter()


@router.post("/sensors/{sensor_id}/calibrations", status_code=202, tags=["Calibration"])
async def start_calibration(
    sensor_id: UUID, body: CalibrationIn, ctx: Editor, db: Db, queue: Queue
) -> JobRef:
    """Calibrate a sensor against a reference"""
    sensor = await network.get_sensor(db, ctx.workspace_id, sensor_id)
    reference = await network.get_sensor(db, ctx.workspace_id, body.reference_sensor_id)
    if sensor.is_reference:
        raise HTTPException(422, "A reference sensor doesn't need calibrating")
    if not reference.is_reference or reference.unit == "raw":
        raise HTTPException(422, "Choose a reference sensor to calibrate against")
    if reference.pollutant != sensor.pollutant:
        raise HTTPException(422, "The sensor and the reference must measure the same pollutant")
    job_id = await jobs.enqueue(
        db,
        queue,
        ctx.workspace_id,
        "calibrate_sensor",
        workspace_id=ctx.workspace_id,
        sensor_id=sensor_id,
        **body.model_dump(),
    )
    return JobRef(job_id=job_id)


@router.get("/sensors/{sensor_id}/calibrations", tags=["Calibration"])
async def list_calibrations(sensor_id: UUID, ctx: Ctx, db: Db) -> list[CalibrationOut]:
    """List a sensor's calibrations, newest first"""
    await network.get_sensor(db, ctx.workspace_id, sensor_id)
    rows = await db.scalars(
        select(Calibration)
        .where(Calibration.sensor_id == sensor_id)
        .order_by(Calibration.created_at.desc())
        .limit(20)
    )
    return [CalibrationOut.model_validate(row) for row in rows]


@router.get("/calibrations/{calibration_id}", tags=["Calibration"])
async def get_calibration(calibration_id: UUID, ctx: Ctx, db: Db) -> CalibrationOut:
    """Get a calibration and its model card"""
    row = await db.scalar(
        select(Calibration).where(
            Calibration.id == calibration_id, Calibration.workspace_id == ctx.workspace_id
        )
    )
    if row is None:
        raise HTTPException(404, "Calibration not found")
    return CalibrationOut.model_validate(row)


@router.get("/drift", tags=["Drift"])
async def list_drift(
    ctx: Ctx, db: Db, sensor_id: UUID | None = None, start: From = None, end: To = None
) -> list[DriftEventOut]:
    """List drift events, newest first"""
    query = (
        select(DriftEvent, Sensor.name.label("sensor_name"), Site.name.label("site_name"))
        .join(Sensor, Sensor.id == DriftEvent.sensor_id)
        .join(Site, Site.id == Sensor.site_id)
        .where(DriftEvent.workspace_id == ctx.workspace_id)
        .order_by(DriftEvent.detected_at.desc())
        .limit(500)
    )
    if sensor_id:
        query = query.where(DriftEvent.sensor_id == sensor_id)
    if start or end:
        start, end = period(start, end, days=365)
        query = query.where(DriftEvent.detected_at >= start, DriftEvent.detected_at < end)
    return [_event(*row) for row in await db.execute(query)]


def _event(event: DriftEvent, sensor_name: str, site_name: str) -> DriftEventOut:
    return DriftEventOut(
        id=event.id,
        sensor_id=event.sensor_id,
        sensor_name=sensor_name,
        site_name=site_name,
        detected_at=event.detected_at,
        kind=event.kind,  # type: ignore[arg-type]
        score=event.score,
        threshold=event.threshold,
        details=DriftDetails.model_validate(event.details),
        acknowledged_at=event.acknowledged_at,
    )


@router.post("/drift/{event_id}/ack", tags=["Drift"])
async def acknowledge_drift(event_id: UUID, ctx: Editor, db: Db) -> DriftEventOut:
    """Mark a drift event as handled"""
    row = (
        await db.execute(
            select(DriftEvent, Sensor.name, Site.name)
            .join(Sensor, Sensor.id == DriftEvent.sensor_id)
            .join(Site, Site.id == Sensor.site_id)
            .where(DriftEvent.id == event_id, DriftEvent.workspace_id == ctx.workspace_id)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(404, "Drift event not found")
    event = row[0]
    if event.acknowledged_at is None:
        event.acknowledged_at, event.acknowledged_by = datetime.now(UTC), ctx.user_id
        await db.commit()
    return _event(*row)


@router.get("/sensors/{sensor_id}/error", tags=["Drift"])
async def get_error_series(sensor_id: UUID, ctx: Ctx, db: Db) -> ErrorSeriesOut:
    """Seven-day error against the reference since the calibration was trained"""
    await network.get_sensor(db, ctx.workspace_id, sensor_id)
    active = await db.scalar(
        select(Calibration).where(
            Calibration.sensor_id == sensor_id, Calibration.status == "active"
        )
    )
    if active is None:
        raise HTTPException(404, "This sensor has no calibration yet")
    daily = await modelling.error_series(db, active)
    card = active.model_card
    return ErrorSeriesOut(
        unit=card["unit"],
        threshold=ERROR_RATIO * card["validation_rmse"][card["algorithm"]],
        points=[
            ErrorPoint(
                day=date.fromisoformat(str(day)[:10]),
                rmse=float(row["rmse"]),
                alert=bool(row["alert"]),
            )
            for day, row in daily.iterrows()
        ],
    )


@router.post("/models/classifier/train", status_code=202, tags=["Classifier"])
async def start_classifier(body: ClassifierTrainIn, ctx: Editor, db: Db, queue: Queue) -> JobRef:
    """Compare K-NN and LightGBM on this workspace's data"""
    target = await network.get_sensor(db, ctx.workspace_id, body.target_sensor_id)
    if body.target_sensor_id in body.feature_sensor_ids:
        raise HTTPException(422, "The target can't also be an input")
    for sensor_id in body.feature_sensor_ids:
        if (await network.get_sensor(db, ctx.workspace_id, sensor_id)).is_reference:
            raise HTTPException(
                422, "A reference sensor can't be an input, because it leaks the answer"
            )
    if body.bands == "standard" and target.pollutant != "no2":
        raise HTTPException(422, "Only NO2 has 1-hour EPA bands. Choose tertile bands instead.")
    if body.val_start >= body.test_start:
        raise HTTPException(422, "Validation must start before the test period")
    job_id = await jobs.enqueue(
        db,
        queue,
        ctx.workspace_id,
        "train_classifier",
        workspace_id=ctx.workspace_id,
        target_sensor_id=body.target_sensor_id,
        feature_sensor_ids=body.feature_sensor_ids,
        bands=body.bands,
        val_start=body.val_start.isoformat(),
        test_start=body.test_start.isoformat(),
    )
    return JobRef(job_id=job_id)


@router.get("/models/classifier", tags=["Classifier"])
async def list_classifier_runs(ctx: Ctx, db: Db) -> list[ClassifierRunOut]:
    """List classifier runs, newest first"""
    rows = await db.scalars(
        select(ClassifierRun)
        .where(ClassifierRun.workspace_id == ctx.workspace_id)
        .order_by(ClassifierRun.created_at.desc())
        .limit(20)
    )
    return [ClassifierRunOut.model_validate(row) for row in rows]


@router.get("/models/classifier/{run_id}", tags=["Classifier"])
async def get_classifier_run(run_id: UUID, ctx: Ctx, db: Db) -> ClassifierRunOut:
    """Get one classifier run"""
    row = await db.scalar(
        select(ClassifierRun).where(
            ClassifierRun.id == run_id, ClassifierRun.workspace_id == ctx.workspace_id
        )
    )
    if row is None:
        raise HTTPException(404, "Run not found")
    return ClassifierRunOut.model_validate(row)
