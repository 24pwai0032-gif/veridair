"""Every figure in a report, read in one place and free of any wording."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from veridair_ml.standards import load_standard

from ..db.models import Calibration, DriftEvent, Sensor, Site, Workspace
from ..schemas import CalibrationCard, ComplianceDay
from ..services import network, reporting
from ..services.sources import each_once

STANDARD = "who_aqg_2021"
LOW_COMPLETENESS = 0.75  # the share EPA asks for before it trusts a day's average


@dataclass(frozen=True)
class Limit:
    site: str
    pollutant: str
    limit: float
    unit: str
    days_over: int
    fewest: int | None  # None when the sensor has no error range
    most: int | None
    days_measured: int
    basis: str


@dataclass(frozen=True)
class Received:
    sensor: str
    site: str
    share: float


@dataclass(frozen=True)
class Calibrated:
    sensor: str
    typical_error: float
    simple_fit_error: float
    range_held: float
    unit: str
    tested_to: date


@dataclass(frozen=True)
class Drifted:
    sensor: str
    day: date
    bias_share: float | None  # negative when it reads too low
    cause: str  # sensor, episode or unknown


@dataclass(frozen=True)
class Facts:
    network: str
    notice: str | None
    start: date
    end: date  # the last day, included
    sensors: int
    reference: int
    uncalibrated: list[str]
    completeness: float | None
    limits: list[Limit]
    received: list[Received]
    calibrated: list[Calibrated]
    drifted: list[Drifted]
    drifting_now: list[str]
    chart: list[tuple[date, float]]  # daily averages of the site in the first row of limits
    standard: str
    standard_url: str
    credits: list[str]
    licences: list[str]

    @property
    def days_over(self) -> int:
        return sum(row.days_over for row in self.limits)

    @property
    def days_over_uncalibrated(self) -> int:
        return sum(row.days_over for row in self.limits if row.fewest is None)

    @property
    def gaps(self) -> list[str]:
        return [r.sensor for r in self.received if r.share < LOW_COMPLETENESS]

    def for_model(self) -> dict[str, Any]:
        """The figures a language model may use in its summary."""
        data = asdict(self)
        for key in ("chart", "received", "notice", "standard_url", "credits", "licences"):
            data.pop(key)
        return data | {"days_over_in_total": self.days_over, "sensors_with_gaps": self.gaps}


async def gather(db: AsyncSession, workspace_id: UUID, start: date, end: date) -> Facts:
    workspace = await db.get_one(Workspace, workspace_id)
    standard = load_standard(STANDARD)
    begin = datetime.combine(start, time(), UTC)
    finish = min(datetime.combine(end, time(), UTC) + timedelta(days=1), datetime.now(UTC))
    sensors = [s for s in await network.list_sensors(db, workspace_id) if s.status != "retired"]

    result = await reporting.compliance(db, workspace_id, standard, begin, finish)
    rows = sorted(result.rows, key=lambda r: (-r.exceedance_days, r.site_name))
    limits = [
        Limit(
            site=r.site_name,
            pollutant=r.pollutant,
            limit=r.limit,
            unit=r.unit,
            days_over=r.exceedance_days,
            fewest=None if r.basis == "uncalibrated" else r.exceedance_days_low,
            most=None if r.basis == "uncalibrated" else r.exceedance_days_high,
            days_measured=r.days_with_data,
            basis=r.basis,
        )
        for r in rows
    ]

    hours = await _hours(db, workspace_id, begin, finish)
    expected = max((finish - begin) / timedelta(hours=1), 1)
    active = [s for s in sensors if s.status == "active"]
    owners = (
        await db.execute(
            select(Site.attribution, Site.license)
            .where(Site.workspace_id == workspace_id)
            .order_by(Site.name)
        )
    ).all()
    received = sorted(
        (Received(s.name, s.site_name, min(hours.get(s.id, 0) / expected, 1.0)) for s in active),
        key=lambda r: (r.share, r.sensor),
    )
    return Facts(
        network=workspace.name,
        notice=workspace.data_notice,
        start=start,
        end=end,
        sensors=len(sensors),
        reference=sum(s.is_reference for s in sensors),
        uncalibrated=[s.name for s in sensors if not s.is_reference and s.calibration_id is None],
        completeness=sum(r.share for r in received) / len(received) if received else None,
        limits=limits,
        received=received,
        calibrated=await _calibrated(db, workspace_id),
        drifted=await _drifted(db, workspace_id, begin, finish),
        drifting_now=[s.name for s in sensors if s.drifting],
        chart=_daily(result.days, rows[0].site_id, rows[0].pollutant) if rows else [],
        standard=standard.name,
        standard_url=str(standard.source_url),
        credits=each_once(credit for credit, _ in owners),
        licences=each_once(licence for _, licence in owners),
    )


def _daily(days: list[ComplianceDay], site: UUID, pollutant: str) -> list[tuple[date, float]]:
    mine = [d for d in days if d.site_id == site and d.pollutant == pollutant]
    return [(d.day, d.mean) for d in sorted(mine, key=lambda d: d.day)]


async def _hours(
    db: AsyncSession, workspace_id: UUID, start: datetime, end: datetime
) -> dict[UUID, int]:
    rows = await db.execute(
        text("""
            SELECT a.sensor_id, count(*) FROM readings_1h a JOIN sensors s ON s.id = a.sensor_id
            WHERE s.workspace_id = :workspace AND a.n > 0
              AND a.bucket >= :start AND a.bucket < :end
            GROUP BY 1
        """),
        {"workspace": workspace_id, "start": start, "end": end},
    )
    return {sensor_id: count for sensor_id, count in rows}


async def _calibrated(db: AsyncSession, workspace_id: UUID) -> list[Calibrated]:
    rows = await db.execute(
        select(Sensor.name, Calibration.model_card)
        .join(Calibration, Calibration.sensor_id == Sensor.id)
        .where(
            Sensor.workspace_id == workspace_id,
            Sensor.status != "retired",
            Calibration.status == "active",
        )
        .order_by(Sensor.name)
    )
    out = []
    for name, raw in rows:
        card = CalibrationCard.model_validate(raw)
        out.append(
            Calibrated(
                sensor=name,
                typical_error=card.metrics["rmse"],
                simple_fit_error=card.baseline_metrics["rmse"],
                range_held=card.uncertainty["coverage"],
                unit=card.unit,
                tested_to=card.windows["test"][1].date(),
            )
        )
    return out


async def _drifted(
    db: AsyncSession, workspace_id: UUID, start: datetime, end: datetime
) -> list[Drifted]:
    rows = await db.execute(
        select(DriftEvent, Sensor.name)
        .join(Sensor, Sensor.id == DriftEvent.sensor_id)
        .join(Site, Site.id == Sensor.site_id)
        .where(
            DriftEvent.workspace_id == workspace_id,
            DriftEvent.detected_at >= start,
            DriftEvent.detected_at < end,
        )
        .order_by(DriftEvent.detected_at.desc())
        .limit(30)
    )
    out = []
    for event, name in rows:
        bias, level = event.details.get("bias"), event.details.get("reference_mean")
        share = bias / level if bias is not None and level else None
        cause = "unknown" if share is None else "sensor" if abs(share) >= 0.1 else "episode"
        out.append(Drifted(name, event.detected_at.date(), share, cause))
    return out
