"""Sites and sensors, always inside one workspace."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from veridair_ml.standards import Standard, categorize, convert, load_standard

from ..db.models import Sensor, Site
from ..schemas import LatestReading, SensorOut
from . import readings
from .exceedance import WINDOW_HOURS, current_value

ONLINE_WITHIN = timedelta(hours=3)
# Official monitors report whole hours, named by their start and published up to 3 hours after
# they end.
REFERENCE_ONLINE_WITHIN = timedelta(hours=5)
CURRENT_WITHIN = timedelta(hours=24)

_LIST = text("""
    SELECT s.id, s.site_id, s.name, s.pollutant, s.unit, s.vendor, s.model, s.is_reference,
           s.status, si.name AS site_name, c.id AS calibration_id,
           c.model_card ->> 'unit' AS cal_unit,
           r.ts, r.value, k.ts AS cal_ts, k.value AS cal_value, k.lo, k.hi,
           EXISTS (
               SELECT FROM drift_events d
               WHERE d.sensor_id = s.id AND d.kind = 'error_drift' AND d.acknowledged_at IS NULL
                 AND (c.trained_to IS NULL OR d.detected_at > c.trained_to)
           ) AS drifting,
           CASE WHEN s.status <> 'active' THEN NULL
                WHEN s.external_ref ->> 'airgradient_location' IS NOT NULL THEN 'airgradient'
                WHEN s.external_ref ->> 'openaq_location' IS NOT NULL THEN 'openaq'
           END AS feed
    FROM sensors s
    JOIN sites si ON si.id = s.site_id
    LEFT JOIN calibrations c ON c.sensor_id = s.id AND c.status = 'active'
    LEFT JOIN LATERAL (
        SELECT ts, value FROM readings WHERE sensor_id = s.id AND value IS NOT NULL
        ORDER BY ts DESC LIMIT 1
    ) r ON true
    LEFT JOIN LATERAL (
        SELECT value, lo, hi, coalesce((
                   SELECT max(ts) FROM readings  -- the newest one in this calibrated hour
                   WHERE sensor_id = s.id AND value IS NOT NULL
                     AND ts >= h.ts AND ts < h.ts + interval '1 hour'
               ), h.ts) AS ts
        FROM calibrated_readings h WHERE sensor_id = s.id
        ORDER BY h.ts DESC LIMIT 1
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
    now = datetime.now(UTC)
    categories = await _categories(db, rows, get_standard(standard), now)
    out = []
    for r in rows:
        within = REFERENCE_ONLINE_WITHIN if r.is_reference else ONLINE_WITHIN
        latest = None
        if r.cal_ts is not None:
            latest = LatestReading(
                ts=r.cal_ts, value=r.cal_value, calibrated=True, lo=r.lo, hi=r.hi
            )
        elif r.ts is not None:
            latest = LatestReading(ts=r.ts, value=r.value, calibrated=False)
        category, average, hours = categories.get(r.id, (None, None, None))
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
                online=r.ts is not None and now - r.ts <= within,
                drifting=r.drifting,
                latest=latest,
                category=category,
                category_value=average,
                category_hours=hours,
                calibration_id=r.calibration_id,
                feed=r.feed,
            )
        )
    return out


async def _categories(
    db: AsyncSession, rows: Sequence[Any], standard: Standard, now: datetime
) -> dict[UUID, tuple[str, float, int]]:
    """Category now, the average behind it, and the hours the standard averages over.

    A sensor that has been silent for a day has no current category.
    """
    if standard.kind != "index":
        return {}
    since = now - 2 * CURRENT_WITHIN - timedelta(hours=1)
    out: dict[UUID, tuple[str, float, int]] = {}
    for calibrated, load in ((True, readings.hourly_calibrated), (False, readings.hourly)):
        members = [
            r
            for r in rows
            if r.pollutant in standard.pollutants
            and (r.cal_ts is not None) == calibrated
            and (calibrated or r.unit != "raw")
            and (newest := r.cal_ts if calibrated else r.ts) is not None
            and now - newest <= CURRENT_WITHIN
        ]
        if not members:
            continue
        frame = await load(db, [r.id for r in members], since, None)
        for r in members:
            bands = standard.pollutants[r.pollutant]
            mean = current_value(readings.one(frame, r.id)["value"], bands.averaging)
            if mean is None:
                continue
            unit = r.cal_unit if calibrated else r.unit
            value = convert([mean], r.pollutant, unit, bands.unit)
            category = categorize(value, standard, r.pollutant)["category"].iloc[0]
            if isinstance(category, str):
                out[r.id] = category, mean, WINDOW_HOURS[bands.averaging]
    return out
