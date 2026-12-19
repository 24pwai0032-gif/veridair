from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import Field
from sqlalchemy import select

from ..db.models import Calibration, Sensor, Site
from ..deps import Cache, Ctx, Db, Editor
from ..schemas import (
    DayCategory,
    Name,
    OverviewOut,
    Schema,
    SensorIn,
    SensorOut,
    SeriesOut,
    SiteIn,
    SiteOut,
    Timezone,
    TrendOut,
)
from ..services import network, readings, reporting

router = APIRouter(tags=["Network"])

CACHE_SECONDS = 60
From = Annotated[datetime | None, Query(alias="from")]
To = Annotated[datetime | None, Query(alias="to")]


class SitePatch(Schema):
    name: Name | None = None
    lat: float | None = Field(None, ge=-90, le=90)
    lon: float | None = Field(None, ge=-180, le=180)
    timezone: Timezone | None = None


class SensorPatch(Schema):
    name: Name | None = None
    status: Literal["active", "paused", "retired"] | None = None


def period(
    start: datetime | None, end: datetime | None, days: int = 30
) -> tuple[datetime, datetime]:
    """A valid UTC range. The default end is the current minute, so repeat calls share a cache."""
    end = end or datetime.now(UTC).replace(second=0, microsecond=0)
    start = start or end - timedelta(days=days)
    start, end = (t if t.tzinfo else t.replace(tzinfo=UTC) for t in (start, end))
    if start >= end:
        raise HTTPException(422, "'from' must be before 'to'")
    if end - start > timedelta(days=366 * 10):
        raise HTTPException(422, "The range can be at most ten years")
    return start, end


@router.get("/overview")
async def get_overview(ctx: Ctx, db: Db, standard: str = "who_aqg_2021") -> OverviewOut:
    """Headline numbers for the last 30 days"""
    return await reporting.overview(
        db, ctx.workspace_id, network.get_standard(standard), datetime.now(UTC)
    )


@router.get("/trends")
async def get_trends(
    ctx: Ctx, db: Db, days: Annotated[int, Query(ge=1, le=30)] = 7
) -> list[TrendOut]:
    """Recent values of every sensor, for sparklines"""
    return await reporting.trends(db, ctx.workspace_id, datetime.now(UTC), days)


@router.get("/sites")
async def list_sites(ctx: Ctx, db: Db) -> list[SiteOut]:
    """List sites"""
    rows = await db.scalars(
        select(Site).where(Site.workspace_id == ctx.workspace_id).order_by(Site.name)
    )
    return [SiteOut.model_validate(row) for row in rows]


@router.post("/sites", status_code=201)
async def create_site(body: SiteIn, ctx: Editor, db: Db) -> SiteOut:
    """Create a site"""
    site = Site(workspace_id=ctx.workspace_id, **body.model_dump())
    db.add(site)
    await db.commit()
    return SiteOut.model_validate(site)


@router.patch("/sites/{site_id}")
async def update_site(site_id: UUID, body: SitePatch, ctx: Editor, db: Db) -> SiteOut:
    """Rename or move a site, or set its time zone"""
    site = await network.get_site(db, ctx.workspace_id, site_id)
    for field, value in body.model_dump(exclude_none=True).items():
        setattr(site, field, value)
    await db.commit()
    return SiteOut.model_validate(site)


@router.get("/sensors")
async def list_sensors(
    ctx: Ctx, db: Db, site_id: UUID | None = None, standard: str = "us_epa_2024"
) -> list[SensorOut]:
    """List sensors with their latest reading, category and drift state"""
    return await network.list_sensors(db, ctx.workspace_id, site_id=site_id, standard=standard)


@router.post("/sensors", status_code=201)
async def create_sensor(body: SensorIn, ctx: Editor, db: Db) -> SensorOut:
    """Create a sensor"""
    await network.get_site(db, ctx.workspace_id, body.site_id)
    sensor = Sensor(workspace_id=ctx.workspace_id, **body.model_dump())
    db.add(sensor)
    await db.commit()
    return (await network.list_sensors(db, ctx.workspace_id, sensor_id=sensor.id))[0]


@router.get("/sensors/{sensor_id}")
async def get_sensor(sensor_id: UUID, ctx: Ctx, db: Db, standard: str = "us_epa_2024") -> SensorOut:
    """Get one sensor"""
    found = await network.list_sensors(db, ctx.workspace_id, sensor_id=sensor_id, standard=standard)
    if not found:
        raise HTTPException(404, "Sensor not found")
    return found[0]


@router.patch("/sensors/{sensor_id}")
async def update_sensor(sensor_id: UUID, body: SensorPatch, ctx: Editor, db: Db) -> SensorOut:
    """Rename a sensor, or pause, resume or retire it"""
    sensor = await network.get_sensor(db, ctx.workspace_id, sensor_id)
    for field, value in body.model_dump(exclude_none=True).items():
        setattr(sensor, field, value)
    await db.commit()
    return (await network.list_sensors(db, ctx.workspace_id, sensor_id=sensor_id))[0]


@router.get("/sensors/{sensor_id}/days")
async def get_days(
    sensor_id: UUID,
    ctx: Ctx,
    db: Db,
    start: From = None,
    end: To = None,
    standard: str = "us_epa_2024",
) -> list[DayCategory]:
    """Daily average, category and exceedance under a standard"""
    sensor = await network.get_sensor(db, ctx.workspace_id, sensor_id)
    start, end = period(start, end, days=90)
    return await reporting.daily_categories(db, sensor, network.get_standard(standard), start, end)


@router.get("/sensors/{sensor_id}/series", response_model=SeriesOut)
async def get_series(
    sensor_id: UUID,
    ctx: Ctx,
    db: Db,
    redis: Cache,
    start: From = None,
    end: To = None,
    resolution: Literal["auto", "raw", "1h", "1d"] = "auto",
    calibrated: bool = False,
) -> Response:
    """Readings for a chart, at most 2,000 points"""
    sensor = await network.get_sensor(db, ctx.workspace_id, sensor_id)
    start, end = period(start, end)
    chosen = readings.pick_resolution(start, end) if resolution == "auto" else resolution
    key = f"series:{sensor_id}:{chosen}:{calibrated}:{start.timestamp()}:{end.timestamp()}"
    if cached := await redis.get(key):
        return Response(cached, media_type="application/json")
    unit = sensor.unit
    if calibrated:
        active = await db.scalar(
            select(Calibration).where(
                Calibration.sensor_id == sensor_id, Calibration.status == "active"
            )
        )
        if active is None:
            raise HTTPException(404, "This sensor has no calibration yet")
        unit = active.model_card["unit"]
    points, downsampled = await readings.series(db, sensor_id, start, end, chosen, calibrated)
    out = SeriesOut(
        sensor_id=sensor_id,
        unit=unit,  # type: ignore[arg-type]
        resolution=chosen,
        calibrated=calibrated,
        downsampled=downsampled,
        points=points,
    )
    # Sent as it is cached. Letting FastAPI validate 2,000 points again takes longer than the query.
    body = out.model_dump_json()
    await redis.set(key, body, ex=CACHE_SECONDS)
    return Response(body, media_type="application/json")
