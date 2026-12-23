"""Turn files and OpenAQ locations into sites, sensors and readings."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import httpx
import pandas as pd
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from veridair_ml.cleaning import Flag, clean

from ..db.models import Sensor, Site
from . import readings
from .csv_format import CsvError, SensorRows, read_csv, split_sensors
from .modelling import JobError, apply_active
from .sources import POLLUTANTS, UNITS, OpenAQ, each_once, licence_of, weather
from .storage import LocalStore

Update = Callable[[str, float], Awaitable[None]]


async def _site(db: AsyncSession, workspace_id: UUID, details: dict[str, Any]) -> Site:
    name = details["site"] or "Unnamed site"
    site = await db.scalar(
        select(Site).where(Site.workspace_id == workspace_id, Site.name == name).limit(1)
    )
    if site is None:
        site = Site(
            workspace_id=workspace_id,
            name=name,
            lat=float(details["lat"] or 0),
            lon=float(details["lon"] or 0),
            timezone=details["timezone"] or "UTC",
            is_reference=details["is_reference"],
        )
        db.add(site)
        await db.flush()
    return site


async def _sensor(db: AsyncSession, workspace_id: UUID, rows: SensorRows) -> Sensor:
    sensor = await db.scalar(
        select(Sensor).where(Sensor.workspace_id == workspace_id, Sensor.name == rows.name).limit(1)
    )
    if sensor is not None:
        return sensor
    details = rows.details
    if not details["pollutant"]:
        raise JobError(
            f"'{rows.name}' is a new sensor, so the file needs a pollutant column for it"
        )
    site = await _site(db, workspace_id, details)
    sensor = Sensor(
        workspace_id=workspace_id,
        site_id=site.id,
        name=rows.name,
        vendor=details["vendor"],
        model=details["model"],
        pollutant=details["pollutant"],
        unit=details["unit"],
        is_reference=details["is_reference"],
    )
    db.add(sensor)
    await db.flush()
    return sensor


async def received_before(db: AsyncSession, sensor_id: UUID, first: datetime) -> pd.Series:
    """The week of readings before ``first``, as they arrived."""
    rows = await db.execute(
        text("""
            SELECT ts, raw_value FROM readings
            WHERE sensor_id = :id AND ts >= :since AND ts < :first AND raw_value IS NOT NULL
            ORDER BY ts
        """),
        {"id": sensor_id, "since": first - timedelta(days=7), "first": first},
    )
    found = {row.ts: row.raw_value for row in rows}
    return pd.Series(found.values(), pd.DatetimeIndex(found.keys(), tz=UTC), dtype=float)


def cleaned(new: pd.DataFrame, before: pd.Series, freq: str, is_reference: bool) -> pd.DataFrame:
    """New readings, checked against the week before them and ready to save.

    Without that week, an outlier that was flagged yesterday would lose its flag at the next update.
    ``new`` has value, temp_c and rh_pct.
    """
    first = new.index.min()
    received = pd.concat([before[before.index < first], new["value"]])
    result = clean(
        received.to_frame("value"),
        sentinel=None,
        max_missing=1.0,
        no_interpolation=["value"] if is_reference else [],
        freq=freq,
    )
    data = result.data.assign(
        raw_value=received.reindex(result.data.index), quality_flag=result.flags["value"]
    )
    data = data.loc[first:].join(new[["temp_c", "rh_pct"]])
    return data[data["quality_flag"] != Flag.MISSING]


async def finish(
    db: AsyncSession,
    engine: AsyncEngine,
    store: LocalStore,
    workspace_id: UUID,
    first: datetime,
    last: datetime,
) -> int:
    await db.commit()
    await readings.refresh_aggregates(engine, first, last)
    return await apply_active(db, store, workspace_id, first)


async def ingest_csv(
    db: AsyncSession,
    engine: AsyncEngine,
    store: LocalStore,
    workspace_id: UUID,
    object_key: str,
    sentinel: float | None,
    update: Update,
) -> dict[str, Any]:
    def parse() -> list[SensorRows]:
        with store.path(object_key).open("rb") as file:
            return split_sensors(read_csv(file), sentinel)

    await update("Read file", 0.05)
    try:
        sensors = [s for s in await asyncio.to_thread(parse) if len(s.readings)]
    except CsvError as error:
        raise JobError(str(error)) from error
    if not sensors:
        raise JobError("The file has no usable readings")

    # One transaction: a file is stored completely or not at all.
    await readings.take_turn(db, workspace_id)
    total = 0
    for i, rows in enumerate(sensors):
        await update("Save readings", 0.2 + 0.6 * i / len(sensors))
        sensor = await _sensor(db, workspace_id, rows)
        total += await readings.save_readings(db, sensor.id, rows.readings)
    await update("Update charts", 0.85)
    first = min(s.readings.index.min() for s in sensors).to_pydatetime()
    last = max(s.readings.index.max() for s in sensors).to_pydatetime()
    calibrated = await finish(db, engine, store, workspace_id, first, last)
    flags = pd.concat([s.readings["quality_flag"] for s in sensors])
    return {
        "sensors": len(sensors),
        "readings": total,
        "interpolated": int((flags == Flag.INTERPOLATED).sum()),
        "outliers": int((flags == Flag.OUTLIER).sum()),
        "calibrated": calibrated,
        "from": first.isoformat(),
        "to": last.isoformat(),
    }


async def ingest_openaq(
    db: AsyncSession,
    engine: AsyncEngine,
    store: LocalStore,
    workspace_id: UUID,
    api_key: str,
    location_ids: list[int],
    days: int,
    update: Update,
) -> dict[str, Any]:
    end = datetime.now(UTC)
    start = end - timedelta(days=days)
    total, found = 0, 0
    first, last = end, start
    await readings.take_turn(db, workspace_id)
    async with httpx.AsyncClient() as client:
        source = OpenAQ(api_key, client)
        for i, location_id in enumerate(location_ids):
            await update("Download from OpenAQ", 0.05 + 0.75 * i / len(location_ids))
            location = await source.location(location_id)
            site = await _openaq_site(db, workspace_id, location)
            conditions = await weather(client, site.lat, site.lon, start)
            for item in location["sensors"]:
                parameter = item["parameter"]
                unit = UNITS.get(parameter["units"])
                if parameter["name"] not in POLLUTANTS or unit is None:
                    continue
                rows = [row async for row in source.hours(item["id"], start, end)]
                if not rows:
                    continue
                frame = pd.DataFrame(rows, columns=["ts", "value"]).drop_duplicates("ts")
                frame = frame.set_index("ts").sort_index()
                frame = frame.assign(
                    temp_c=None if conditions is None else conditions["temp_c"],
                    rh_pct=None if conditions is None else conditions["rh_pct"],
                ).astype(float)
                sensor = await _openaq_sensor(db, workspace_id, site, location, item, unit)
                before = await received_before(db, sensor.id, frame.index.min().to_pydatetime())
                data = cleaned(frame, before, "h", bool(location["isMonitor"]))
                total += await readings.save_readings(db, sensor.id, data)
                found += 1
                first = min(first, data.index.min().to_pydatetime())
                last = max(last, data.index.max().to_pydatetime())
    if not total:
        raise JobError("OpenAQ has no PM2.5, NO2, CO or O3 readings there for this period")
    await update("Update charts", 0.85)
    await finish(db, engine, store, workspace_id, first, last)
    return {"sites": len(location_ids), "sensors": found, "readings": total}


async def _openaq_site(db: AsyncSession, workspace_id: UUID, location: dict[str, Any]) -> Site:
    name = location["name"] or f"OpenAQ {location['id']}"
    licence, attribution = licence_of(location)
    site = await db.scalar(
        select(Site).where(Site.workspace_id == workspace_id, Site.name == name).limit(1)
    )
    if site is None:
        site = Site(
            workspace_id=workspace_id,
            name=name,
            lat=location["coordinates"]["latitude"],
            lon=location["coordinates"]["longitude"],
            timezone=location.get("timezone") or "UTC",
            is_reference=bool(location["isMonitor"]),
        )
        db.add(site)
    # A site by this name can also hold sensors from someone else.
    site.license = "; ".join(each_once([site.license, licence])) or None
    site.attribution = "; ".join(each_once([site.attribution, attribution]))
    await db.flush()
    return site


async def _openaq_sensor(
    db: AsyncSession,
    workspace_id: UUID,
    site: Site,
    location: dict[str, Any],
    item: dict[str, Any],
    unit: str,
) -> Sensor:
    sensor = await db.scalar(
        select(Sensor).where(
            Sensor.workspace_id == workspace_id,
            Sensor.external_ref["openaq_sensor"].astext == str(item["id"]),
        )
    )
    if sensor is None:
        sensor = Sensor(
            workspace_id=workspace_id,
            site_id=site.id,
            name=f"{site.name} {item['parameter'].get('displayName') or item['parameter']['name']}",
            vendor=(location.get("instruments") or [{}])[0].get("name"),
            pollutant=item["parameter"]["name"],
            unit=unit,
            is_reference=bool(location["isMonitor"]),
            external_ref={"openaq_sensor": item["id"], "openaq_location": location["id"]},
        )
        db.add(sensor)
        await db.flush()
    return sensor


async def linked_locations(db: AsyncSession) -> dict[UUID, list[int]]:
    """OpenAQ locations to refresh, by workspace."""
    rows = await db.execute(
        text("""
            SELECT DISTINCT workspace_id, (external_ref ->> 'openaq_location')::int
            FROM sensors WHERE external_ref ? 'openaq_location' AND status = 'active'
        """)
    )
    out: dict[UUID, list[int]] = {}
    for workspace_id, location in rows:
        out.setdefault(workspace_id, []).append(location)
    return out
