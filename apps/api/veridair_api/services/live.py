"""Sensors from AirGradient's open map: find them, load their history, and keep them up to date."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Final, cast
from uuid import UUID

import httpx
import pandas as pd
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from veridair_ml.cleaning import fill_short_gaps

from ..db.models import Sensor, Site
from ..schemas import FoundSensor, NearbyOut
from . import readings
from .ingest import Update, cleaned, finish, received_before
from .modelling import JobError
from .sources import (
    AirGradient,
    Bucket,
    Measure,
    SourceError,
    credit_of,
    distance_km,
    each_once,
    find_place,
    weather,
)
from .storage import LocalStore

log = logging.getLogger("veridair.live")

FIRST_DAYS: Final = 90
FINE_DAYS: Final = 15  # charts show single readings for up to 14 days
SAME_SITE_KM: Final = 0.05
LATE: Final = timedelta(hours=3)  # the newest average is still filling, and short gaps can close
MAX_FOUND: Final = 60
LINK: Final = "airgradient_location"
FREQUENCY: Final[dict[Bucket, str]] = {"15m": "15min", "1h": "h"}
PLAUSIBLE: Final = {"temp_c": (-60, 60), "rh_pct": (0, 100)}


@dataclass(frozen=True)
class Feed:
    """A sensor on the map that is linked to one of ours."""

    sensor_id: UUID
    location_id: int
    is_reference: bool
    lat: float
    lon: float
    start: datetime


@dataclass(frozen=True)
class _Part:
    bucket: Bucket
    frame: pd.DataFrame


async def find(db: AsyncSession, workspace_id: UUID, name: str, radius_km: float) -> NearbyOut:
    """Sensors around a place that sent a PM2.5 reading in the last day."""
    async with httpx.AsyncClient() as client:
        place = await find_place(client, name)
        found = await AirGradient(client).near(place.lat, place.lon, radius_km)
    ours = await db.scalars(
        select(Sensor.external_ref[LINK].astext).where(
            Sensor.workspace_id == workspace_id, Sensor.status == "active"
        )
    )
    linked = set(ours)
    return NearbyOut(
        place=place.name,
        lat=place.lat,
        lon=place.lon,
        timezone=place.timezone,
        total=len(found),
        sensors=[
            FoundSensor(
                location_id=item["locationId"],
                name=_name(item),
                lat=item["latitude"],
                lon=item["longitude"],
                distance_km=round(item["distance_km"], 1),
                is_reference=item["sensorType"] == AirGradient.REFERENCE,
                pm25=item["pm25"],
                measured_at=item["measuredAt"],
                source=item["dataSource"],
                linked=str(item["locationId"]) in linked,
            )
            for item in found[:MAX_FOUND]
        ],
    )


async def add(
    db: AsyncSession,
    engine: AsyncEngine,
    store: LocalStore,
    workspace_id: UUID,
    location_ids: list[int],
    days: int,
    timezone: str | None,
    update: Update,
) -> dict[str, Any]:
    """Link places on the map and load their history. Everything is saved, or nothing."""
    now = datetime.now(UTC)
    start = now - timedelta(days=days)
    async with httpx.AsyncClient() as client:
        source = AirGradient(client)
        await update("Download readings", 0.02)
        places = await asyncio.gather(*(source.location(i) for i in dict.fromkeys(location_ids)))
        # A reference makes its site first, so the sensors beside it join that site.
        places.sort(key=lambda place: place["sensorType"] != AirGradient.REFERENCE)
        downloads = [
            asyncio.ensure_future(
                _download(
                    client,
                    source,
                    place["locationId"],
                    place["sensorType"] == AirGradient.REFERENCE,
                    (place["latitude"], place["longitude"]),
                    start,
                    now,
                )
            )
            for place in places
        ]
        try:
            for done, download in enumerate(downloads, 1):
                await download
                await update("Download readings", 0.02 + 0.8 * done / len(downloads))
        finally:
            for download in downloads:
                download.cancel()

    await readings.take_turn(db, workspace_id)
    total, spans = 0, []
    for place, download in zip(places, downloads, strict=True):
        if not (parts := download.result()):
            continue
        sensor = await _sensor(db, workspace_id, place, timezone)
        saved, span = await _save(db, sensor.id, sensor.is_reference, parts)
        total += saved
        spans.append(span)
    if not total:
        raise JobError("These sensors sent no PM2.5 readings in this period")
    await update("Update charts", 0.85)
    first, last = min(a for a, _ in spans), max(b for _, b in spans)
    await finish(db, engine, store, workspace_id, first, last)
    return {"sensors": len(spans), "readings": total}


async def feeds(db: AsyncSession) -> dict[UUID, list[Feed]]:
    """Linked sensors by workspace, and the time from which each needs readings."""
    rows = await db.execute(
        text("""
            SELECT s.workspace_id, s.id, (s.external_ref ->> :link)::bigint AS location,
                   s.is_reference, si.lat, si.lon,
                   (SELECT max(ts) FROM readings r WHERE r.sensor_id = s.id) AS newest
            FROM sensors s JOIN sites si ON si.id = s.site_id
            WHERE s.external_ref ->> :link IS NOT NULL AND s.status = 'active'
        """),
        {"link": LINK},
    )
    oldest = datetime.now(UTC) - timedelta(days=FIRST_DAYS)
    out: dict[UUID, list[Feed]] = {}
    for r in rows:
        start = max(r.newest - LATE, oldest) if r.newest else oldest
        out.setdefault(r.workspace_id, []).append(
            Feed(r.id, r.location, r.is_reference, r.lat, r.lon, start)
        )
    return out


async def refresh(
    db: AsyncSession,
    engine: AsyncEngine,
    store: LocalStore,
    workspace_id: UUID,
    linked: list[Feed],
) -> int:
    """Load what is new. A sensor the map can't answer for doesn't hold up the others.

    When it answers for none of them, that is an error.
    """
    now = datetime.now(UTC)
    async with httpx.AsyncClient() as client:
        source = AirGradient(client)
        results = await asyncio.gather(
            *(
                _download(
                    client, source, f.location_id, f.is_reference, (f.lat, f.lon), f.start, now
                )
                for f in linked
            ),
            return_exceptions=True,
        )
    if all(isinstance(parts, SourceError) for parts in results):
        raise cast(SourceError, results[0])
    await readings.take_turn(db, workspace_id)
    total, spans = 0, []
    for feed, parts in zip(linked, results, strict=True):
        if isinstance(parts, SourceError):
            log.warning("No news from place %s: %s", feed.location_id, parts)
        elif isinstance(parts, BaseException):
            raise parts
        elif parts:
            saved, span = await _save(db, feed.sensor_id, feed.is_reference, parts)
            total += saved
            spans.append(span)
    if spans:
        first, last = min(a for a, _ in spans), max(b for _, b in spans)
        await finish(db, engine, store, workspace_id, first, last)
    return total


async def _download(
    client: httpx.AsyncClient,
    source: AirGradient,
    location_id: int,
    is_reference: bool,
    position: tuple[float, float],
    start: datetime,
    now: datetime,
) -> list[_Part]:
    """Value, temp_c and rh_pct: every 15 minutes for the last two weeks, hourly before that.

    A reference reports every hour, so its readings stay hourly. The map takes them from OpenAQ,
    which names an hour by its end. Here, as everywhere in Veridair, an hour is named by its start.
    """
    start = start.replace(minute=0, second=0, microsecond=0)
    edge = (now - timedelta(days=FINE_DAYS)).replace(hour=0, minute=0, second=0, microsecond=0)
    spans: list[tuple[Bucket, datetime, datetime]]
    if is_reference:
        spans = [("1h", start, now)]
    elif start < edge:
        spans = [("1h", start, edge), ("15m", edge, now)]
    else:
        spans = [("15m", start, now)]
    wanted: dict[str, Measure] = {"value": "pm25"}
    if not is_reference:
        wanted |= {"temp_c": "atmp", "rh_pct": "rhum"}

    jobs = [
        source.history(location_id, measure, first, last, bucket)
        for bucket, first, last in spans
        for measure in wanted.values()
    ]
    columns = iter(await asyncio.gather(*jobs))
    parts = []
    for bucket, _, _ in spans:
        frame = pd.DataFrame({name: next(columns) for name in wanted})
        frame = frame.reindex(columns=["value", "temp_c", "rh_pct"]).astype(float)
        for name, (low, high) in PLAUSIBLE.items():
            frame[name] = frame[name].where(frame[name].between(low, high))
        if is_reference:
            frame = frame.shift(freq="-1h")
        frame = frame[frame["value"].notna().cummax()]  # start at the first real reading
        if not frame.empty:
            parts.append(_Part(bucket, frame))
    if not is_reference and parts and all(p.frame["temp_c"].isna().all() for p in parts):
        # Some sensors measure only dust, and calibration needs the weather.
        around = await weather(client, *position, start)
        if around is not None:
            for part in parts:
                hour = pd.DatetimeIndex(part.frame.index).floor("h")
                part.frame[["temp_c", "rh_pct"]] = around.reindex(hour).to_numpy()
    return parts


async def _save(
    db: AsyncSession, sensor_id: UUID, is_reference: bool, parts: list[_Part]
) -> tuple[int, tuple[datetime, datetime]]:
    total = 0
    for part in parts:
        before = await received_before(db, sensor_id, part.frame.index.min().to_pydatetime())
        data = cleaned(part.frame, before, FREQUENCY[part.bucket], is_reference)
        for name in PLAUSIBLE:
            hours = 3 if part.bucket == "1h" else 12
            data[name], _ = fill_short_gaps(data[name], hours)
        total += await readings.save_readings(db, sensor_id, data)
    first, last = parts[0].frame.index.min(), parts[-1].frame.index.max()
    return total, (first.to_pydatetime(), last.to_pydatetime())


def _name(place: dict[str, Any]) -> str:
    name = " ".join(str(place.get("locationName") or "").split())
    return name[:110] or f"Place {place['locationId']}"


async def _site(
    db: AsyncSession, workspace_id: UUID, place: dict[str, Any], timezone: str | None
) -> Site:
    """The site at this spot. A sensor is only calibrated against a reference at its own site."""
    here = (place["latitude"], place["longitude"])
    sites = await db.scalars(select(Site).where(Site.workspace_id == workspace_id))
    near = sorted((distance_km(here, (s.lat, s.lon)), s.name, s) for s in sites.all())
    if near and near[0][0] <= SAME_SITE_KM:
        site = near[0][2]
    else:
        site = Site(
            workspace_id=workspace_id,
            name=_name(place),
            lat=here[0],
            lon=here[1],
            timezone=timezone or place.get("timezone") or "UTC",
            is_reference=place["sensorType"] == AirGradient.REFERENCE,
        )
        db.add(site)
    licence, credit = credit_of(place)
    site.license = "; ".join(each_once([site.license, licence])) or None
    site.attribution = "; ".join(each_once([site.attribution, credit]))
    await db.flush()
    return site


async def _sensor(
    db: AsyncSession, workspace_id: UUID, place: dict[str, Any], timezone: str | None
) -> Sensor:
    sensor = await db.scalar(
        select(Sensor).where(
            Sensor.workspace_id == workspace_id,
            Sensor.external_ref[LINK].astext == str(place["locationId"]),
        )
    )
    if sensor is not None:
        sensor.status = "active"  # adding it again is how a retired one comes back
        return sensor
    site = await _site(db, workspace_id, place, timezone)
    own = place["dataSource"] == "AirGradient"
    sensor = Sensor(
        workspace_id=workspace_id,
        site_id=site.id,
        name=f"{_name(place)} PM2.5",
        vendor="AirGradient" if own else None,
        pollutant="pm25",
        unit="ug/m3",
        is_reference=place["sensorType"] == AirGradient.REFERENCE,
        external_ref={LINK: place["locationId"]},
    )
    db.add(sensor)
    await db.flush()
    return sensor
