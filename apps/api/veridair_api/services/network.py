"""Sites and sensors, always inside one workspace."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import bindparam, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from veridair_ml.standards import Standard, categorize, convert, load_standard

from ..db.models import Sensor, Site
from ..schemas import LatestReading, SensorOut
from . import readings
from .exceedance import current_value

ONLINE_WITHIN = timedelta(hours=3)

_LIST = text("""
    SELECT s.id, s.site_id, s.name, s.pollutant, s.unit, s.vendor, s.model, s.is_reference,
           s.status, si.name AS site_name, c.id AS calibration_id,
           c.model_card ->> 'unit' AS cal_unit,
           r.ts, r.value, k.ts AS cal_ts, k.value AS cal_value, k.lo, k.hi,
           EXISTS (
               SELECT FROM drift_events d
               WHERE d.sensor_id = s.id AND d.kind = 'error_drift' AND d.acknowledged_at IS NULL
                 AND (c.trained_to IS NULL OR d.detected_at > c.trained_to)
           ) AS drifting
    FROM sensors s
    JOIN sites si ON si.id = s.site_id
    LEFT JOIN calibrations c ON c.sensor_id = s.id AND c.status = 'active'
    LEFT JOIN LATERAL (
        SELECT ts, value FROM readings WHERE sensor_id = s.id AND value IS NOT NULL
        ORDER BY ts DESC LIMIT 1
    ) r ON true
    LEFT JOIN LATERAL (
        SELECT ts, value, lo, hi FROM calibrated_readings WHERE sensor_id = s.id
        ORDER BY ts DESC LIMIT 1
    ) k ON true
    WHERE s.workspace_id = :workspace
      AND (cast(:sensor AS uuid) IS NULL OR s.id = :sensor)
      AND (cast(:site AS uuid) IS NULL OR s.site_id = :site)
    ORDER BY si.name, s.name
""")


async def get_sensor(db: AsyncSession, workspace_id: UUID, sensor_id: UUID) -> Sensor:
    sensor = await db.scalar(
        select(Sensor).where(Sensor.id == sensor_id, Sensor.workspace_id == workspace_id)
    )
    if sensor is None:
        raise HTTPException(404, "Sensor not found")
    return sensor


async def get_site(db: AsyncSession, workspace_id: UUID, site_id: UUID) -> Site:
    site = await db.scalar(
        select(Site).where(Site.id == site_id, Site.workspace_id == workspace_id)
    )
    if site is None:
        raise HTTPException(404, "Site not found")
    return site


def get_standard(code: str) -> Standard:
    try:
        return load_standard(code)
    except KeyError as error:
        raise HTTPException(404, f"Unknown standard '{code}'") from error


async def list_sensors(
    db: AsyncSession,
    workspace_id: UUID,
    *,
    sensor_id: UUID | None = None,
    site_id: UUID | None = None,
    standard: str = "us_epa_2024",
) -> list[SensorOut]:
    rows = (
        await db.execute(_LIST, {"workspace": workspace_id, "sensor": sensor_id, "site": site_id})
    ).all()
    categories = await _categories(db, rows, get_standard(standard))
    now = datetime.now(UTC)
    out = []
    for r in rows:
        latest = None
        if r.cal_ts is not None:
            latest = LatestReading(
                ts=r.cal_ts, value=r.cal_value, calibrated=True, lo=r.lo, hi=r.hi
            )
        elif r.ts is not None:
            latest = LatestReading(ts=r.ts, value=r.value, calibrated=False)
        out.append(
            SensorOut(
                id=r.id,
                site_id=r.site_id,
                site_name=r.site_name,
                name=r.name,
                pollutant=r.pollutant,
                unit=r.cal_unit if r.cal_ts is not None else r.unit,
                vendor=r.vendor,
                model=r.model,
                is_reference=r.is_reference,
                status=r.status,
                online=r.ts is not None and now - r.ts <= ONLINE_WITHIN,
                drifting=r.drifting,
                latest=latest,
                category=categories.get(r.id),
                calibration_id=r.calibration_id,
            )
        )
    return out


async def _categories(db: AsyncSession, rows: Sequence[Any], standard: Standard) -> dict[UUID, str]:
    """Current category per sensor, over the averaging period the standard asks for."""
    if standard.kind != "index":
        return {}
    wanted = [
        r
        for r in rows
        if r.pollutant in standard.pollutants and (r.cal_ts is not None or r.unit != "raw")
    ]
    groups = {True: [r for r in wanted if r.cal_ts is not None]}
    groups[False] = [r for r in wanted if r.cal_ts is None and r.ts is not None]
    out = {}
    for calibrated, members in groups.items():
        if not members:
            continue
        newest = {r.id: (r.cal_ts if calibrated else r.ts) for r in members}
        load = _RECENT_CALIBRATED if calibrated else _RECENT
        recent = (
            await db.execute(load, {"ids": [r.id for r in members], "since": min(newest.values())})
        ).all()
        frame = readings._indexed(recent, ["value"])
        for r in members:
            bands = standard.pollutants[r.pollutant]
            mean = current_value(readings.one(frame, r.id)["value"], bands.averaging)
            if mean is None:
                continue
            unit = r.cal_unit if calibrated else r.unit
            value = convert([mean], r.pollutant, unit, bands.unit)
            category = categorize(value, standard, r.pollutant)["category"].iloc[0]
            if isinstance(category, str):
                out[r.id] = category
    return out


_RECENT = text("""
    SELECT sensor_id, time_bucket('1 hour', ts) AS ts, avg(value) AS value FROM readings
    WHERE sensor_id IN :ids AND ts > cast(:since AS timestamptz) - INTERVAL '25 hours'
    GROUP BY 1, 2
""").bindparams(bindparam("ids", expanding=True))
_RECENT_CALIBRATED = text("""
    SELECT sensor_id, ts, value FROM calibrated_readings
    WHERE sensor_id IN :ids AND ts > cast(:since AS timestamptz) - INTERVAL '25 hours'
""").bindparams(bindparam("ids", expanding=True))
