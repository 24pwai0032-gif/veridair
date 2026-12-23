"""Workspace-level numbers: compliance, the overview and the public page."""

from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
from typing import Any, Literal
from uuid import UUID

import pandas as pd
from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from veridair_ml.standards import Standard

from ..db.models import Calibration, Sensor, Site, Workspace
from ..schemas import (
    ComplianceDay,
    ComplianceOut,
    ComplianceRow,
    DayCategory,
    OverviewOut,
    PublicSite,
    PublicStatusOut,
    SensorOut,
    TrendOut,
)
from . import network, readings
from .exceedance import daily_exceedances, rule_for

Basis = Literal["reference", "calibrated", "uncalibrated"]
_BASIS_RANK: dict[str, int] = {"reference": 0, "calibrated": 1, "uncalibrated": 2}


async def compliance(
    db: AsyncSession, workspace_id: UUID, standard: Standard, start: datetime, end: datetime
) -> ComplianceOut:
    """Exceedance days per site and pollutant, from the most trustworthy sensor at each site."""
    rows = (
        await db.execute(
            select(Sensor, Site, Calibration.model_card["unit"].astext)
            .join(Site, Site.id == Sensor.site_id)
            .outerjoin(
                Calibration,
                (Calibration.sensor_id == Sensor.id) & (Calibration.status == "active"),
            )
            .where(Sensor.workspace_id == workspace_id, Sensor.status != "retired")
            .order_by(Site.name, Sensor.name)
        )
    ).all()

    best: dict[tuple[UUID, str], tuple[Basis, Sensor, Site, str]] = {}
    for sensor, site, calibrated_unit in rows:
        if rule_for(standard, sensor.pollutant) is None:
            continue
        basis: Basis
        if sensor.is_reference:
            basis, unit = "reference", sensor.unit
        elif calibrated_unit:
            basis, unit = "calibrated", calibrated_unit
        elif sensor.unit != "raw":
            basis, unit = "uncalibrated", sensor.unit
        else:
            continue
        key = (site.id, sensor.pollutant)
        if key not in best or _BASIS_RANK[basis] < _BASIS_RANK[best[key][0]]:
            best[key] = (basis, sensor, site, unit)

    plain = [s.id for basis, s, _, _ in best.values() if basis != "calibrated"]
    calibrated = [s.id for basis, s, _, _ in best.values() if basis == "calibrated"]
    raw = await readings.hourly(db, plain, start, end) if plain else None
    corrected = await readings.hourly_calibrated(db, calibrated, start, end) if calibrated else None

    out, days = [], []
    for (site_id, pollutant), (basis, sensor, site, unit) in best.items():
        source = corrected if basis == "calibrated" else raw
        if source is None:
            continue
        hourly = readings.one(source, sensor.id)
        if hourly.empty:
            continue
        hourly = hourly.reindex(columns=["value", "lo", "hi"])
        daily = daily_exceedances(hourly, standard, pollutant, unit, site.timezone)
        rule = rule_for(standard, pollutant)
        if rule is None or daily.empty:
            continue
        out.append(
            ComplianceRow(
                site_id=site_id,
                site_name=site.name,
                pollutant=sensor.pollutant,  # type: ignore[arg-type]
                averaging=rule.averaging,
                limit=rule.limit,
                unit=rule.unit,
                basis=basis,
                days_with_data=len(daily),
                exceedance_days=int(daily["exceeds"].sum()),
                exceedance_days_low=int(daily["at_least"].sum()),
                exceedance_days_high=int(daily["at_most"].sum()),
                allowed_per_year=rule.allowed_per_year,
            )
        )
        days += [
            ComplianceDay(
                site_id=site_id,
                pollutant=sensor.pollutant,  # type: ignore[arg-type]
                **_day(day, row),
            )
            for day, row in daily.iterrows()
        ]
    return ComplianceOut(standard=standard.code, rows=out, days=days)


def _day(day: object, row: pd.Series) -> dict[str, Any]:
    return {
        "day": pd.Timestamp(str(day)).date(),
        "mean": float(row["mean"]),
        "category": row["category"] if isinstance(row["category"], str) else None,
        "exceeds": bool(row["exceeds"]),
        "certain": bool(row["at_least"] == row["at_most"]),
    }


async def daily_categories(
    db: AsyncSession, sensor: Sensor, standard: Standard, start: datetime, end: datetime
) -> list[DayCategory]:
    """One sensor's days, from its calibrated values when it has them."""
    if rule_for(standard, sensor.pollutant) is None:
        return []
    active = await db.scalar(
        select(Calibration).where(
            Calibration.sensor_id == sensor.id, Calibration.status == "active"
        )
    )
    if active is not None:
        unit = str(active.model_card["unit"])
        frame = await readings.hourly_calibrated(db, [sensor.id], start, end)
    elif sensor.unit != "raw":
        unit = sensor.unit
        frame = await readings.hourly(db, [sensor.id], start, end)
    else:
        return []
    hourly = readings.one(frame, sensor.id).reindex(columns=["value", "lo", "hi"])
    if hourly.empty:
        return []
    site = await db.get_one(Site, sensor.site_id)
    daily = daily_exceedances(hourly, standard, sensor.pollutant, unit, site.timezone)
    starts = pd.DatetimeIndex(daily.index).tz_convert("UTC").to_pydatetime()
    return [
        DayCategory(**_day(day, row), start=start)
        for start, (day, row) in zip(starts, daily.iterrows(), strict=True)
    ]


async def trends(db: AsyncSession, workspace_id: UUID, now: datetime, days: int) -> list[TrendOut]:
    """Small series for sparklines, for every sensor in one query."""
    step = timedelta(hours=6)
    rows = await db.execute(
        text("""
            SELECT a.sensor_id, time_bucket('6 hours', a.bucket) AS slot,
                   sum(a.avg * a.n) / nullif(sum(a.n), 0) AS value
            FROM readings_1h a JOIN sensors s ON s.id = a.sensor_id
            WHERE s.workspace_id = :workspace AND s.status <> 'retired'
              AND a.bucket >= :start AND a.bucket < :now
            GROUP BY 1, 2
        """),
        {"workspace": workspace_id, "start": now - timedelta(days=days), "now": now},
    )
    epoch = datetime(2000, 1, 3, tzinfo=UTC)  # TimescaleDB lines its buckets up with this Monday
    first = epoch + (now - timedelta(days=days) - epoch) // step * step
    size = (now - first) // step + 1
    series: dict[UUID, list[float | None]] = {}
    for sensor_id, slot, value in rows:
        values = series.setdefault(sensor_id, [None] * size)
        values[(slot - first) // step] = None if value is None else round(value, 2)
    return [TrendOut(sensor_id=i, values=v) for i, v in series.items()]


async def overview(
    db: AsyncSession, workspace_id: UUID, standard: Standard, now: datetime
) -> OverviewOut:
    """Headline numbers. Completeness and exceedances cover the last 30 days."""
    sensors = await network.list_sensors(db, workspace_id)
    active = [s for s in sensors if s.status == "active"]
    start = datetime.combine(now.date() - timedelta(days=30), time(), UTC)
    hours = await db.scalar(
        text("""
            SELECT count(*) FROM readings_1h a JOIN sensors s ON s.id = a.sensor_id
            WHERE s.workspace_id = :workspace AND s.status = 'active' AND a.n > 0
              AND a.bucket >= :start AND a.bucket < :now
        """),
        {"workspace": workspace_id, "start": start, "now": now},
    )
    expected = len(active) * (now - start) / timedelta(hours=1)
    rows = (await compliance(db, workspace_id, standard, start, now)).rows
    return OverviewOut(
        sensors_total=len(active),
        sensors_online=sum(s.online for s in active),
        sensors_drifting=sum(s.drifting for s in active),
        completeness_pct=round(min(100 * (hours or 0) / expected, 100), 1) if expected else None,
        days_measured=sum(r.days_with_data for r in rows),
        exceedance_days=sum(r.exceedance_days for r in rows),
        exceedance_days_low=sum(r.exceedance_days_low for r in rows),
        exceedance_days_high=sum(r.exceedance_days_high for r in rows),
        exceedance_days_uncalibrated=sum(
            r.exceedance_days for r in rows if r.basis == "uncalibrated"
        ),
    )


def _trust(sensor: SensorOut) -> int:
    return 2 if sensor.is_reference else 1 if sensor.calibration_id else 0


async def public_status(db: AsyncSession, slug: str, standard: Standard) -> PublicStatusOut:
    workspace = await db.scalar(
        select(Workspace).where(Workspace.slug == slug, Workspace.public_status.is_(True))
    )
    if workspace is None:
        raise HTTPException(404, "This status page doesn't exist or isn't public")
    sensors = await network.list_sensors(db, workspace.id, standard=standard.code)
    order = {c: i for i, c in enumerate(standard.category_codes)}
    sites, worst_of = [], {}
    for site in await db.scalars(
        select(Site).where(Site.workspace_id == workspace.id).order_by(Site.name)
    ):
        here = [s for s in sensors if s.site_id == site.id and s.category and s.latest]
        # A site shows its worst pollutant, as official indexes do, from the best sensor for it.
        worst = max(here, key=lambda s: (order[s.category or ""], _trust(s)), default=None)
        if worst:
            worst_of[site.name] = (order[worst.category or ""], worst.category_value or 0)
        sites.append(
            PublicSite(
                name=site.name,
                lat=site.lat,
                lon=site.lon,
                pollutant=worst.pollutant if worst else None,
                category=worst.category if worst else None,
                updated_at=worst.latest.ts if worst and worst.latest else None,
                attribution=site.attribution,
                license=site.license,
            )
        )
    return PublicStatusOut(
        workspace=workspace.name,
        data_notice=workspace.data_notice,
        live=any(s.feed and s.status == "active" for s in sensors),
        standard=standard.code,
        worst=max(worst_of, key=lambda name: worst_of[name], default=None),
        sites=sites,
    )
