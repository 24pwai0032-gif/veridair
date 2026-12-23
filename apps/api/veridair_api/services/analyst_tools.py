"""What the analyst agent can do. Each tool reads one workspace and can't change anything."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from difflib import get_close_matches
from typing import Any, Final, Literal
from uuid import UUID

import pandas as pd
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from veridair_agents import advice, sql_guard
from veridair_agents.analyst import Tool, ToolError, ToolOutput
from veridair_agents.llm import ToolSpec

from ..db.models import Calibration, DriftEvent, Sensor, Site
from ..schemas import CalibrationCard, SensorOut
from . import network, readings, reporting

MAX_LISTED: Final = 40
CHART_POINTS: Final = 180
VIEW_COLUMNS: Final = """\
v_sensor_summary(sensor, site, vendor, model, pollutant, unit, status, is_reference, calibration, \
calibrated_at, calibration_rmse, last_reading_at); \
v_drift_events(sensor, site, detected_at, kind, score, threshold, acknowledged_at); \
v_exceedances(sensor, site, pollutant, unit, day, daily_mean, daily_max, hours), one row per \
sensor and day of uncorrected readings"""


class _Args(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class _Period(_Args):
    start: date | None = Field(None, description="First day. Default: 29 days before the last day")
    end: date | None = Field(None, description="Last day, included. Default: today")

    def bounds(self) -> tuple[datetime, datetime]:
        last = self.end or datetime.now(UTC).date()
        first = self.start or last - timedelta(days=29)
        if first > last:
            raise ToolError("The first day is after the last day")
        if (last - first).days > 400:
            raise ToolError("Ask for at most 400 days")
        begin = datetime.combine(first, time(), UTC)
        return begin, datetime.combine(last, time(), UTC) + timedelta(days=1)


class ListSensors(_Args):
    site: str | None = None
    pollutant: Literal["pm25", "no2", "co", "o3", "nox", "nmhc"] | None = None
    state: Literal["any", "drifting", "offline", "uncalibrated", "reference"] = "any"


class SeriesStats(_Period):
    sensor: str = Field(description="Sensor name")


class DriftEvents(_Period):
    sensor: str | None = Field(None, description="Sensor name. Default: every sensor")


class OneSensor(_Args):
    sensor: str = Field(description="Sensor name")


class ComplianceArgs(_Period):
    standard: Literal["who_aqg_2021", "us_epa_2024"] = "who_aqg_2021"


class Query(_Args):
    sql: str = Field(description="One PostgreSQL SELECT")


class Guidance(_Args):
    pollutant: Literal["pm25", "no2", "co"]
    category: Literal["good", "moderate", "usg", "unhealthy", "very_unhealthy", "hazardous"]
    group: Literal["general", "sensitive_group", "outdoor_worker", "school"] = "general"


@dataclass(frozen=True)
class _Tool:
    spec: ToolSpec
    arguments: type[_Args]
    call: Callable[[Any], Awaitable[ToolOutput]]
    db: AsyncSession

    async def run(self, arguments: dict[str, Any]) -> ToolOutput:
        try:
            checked = self.arguments.model_validate(arguments)
        except ValidationError as error:
            problems = [f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in error.errors()]
            raise ToolError("; ".join(problems)) from error
        try:
            return await self.call(checked)
        finally:
            await self.db.close()  # the model may think for a while, so give the connection back


def _number(value: float | None, digits: int = 2) -> float | None:
    return None if value is None or pd.isna(value) else round(float(value), digits)


def _stamp(value: datetime) -> str:
    return value.astimezone(UTC).strftime("%Y-%m-%d %H:%M")


class AnalystTools:
    def __init__(self, db: AsyncSession, readonly: AsyncEngine | None, workspace_id: UUID) -> None:
        self._db, self._readonly, self._workspace = db, readonly, workspace_id

    def all(self) -> dict[str, Tool]:
        tools: list[tuple[Any, type[_Args], str]] = [
            (
                self.list_sensors,
                ListSensors,
                "Sensors with their site, newest reading, category and state, and counts for the "
                "whole network. Use it to find a sensor's name or to count sensors.",
            ),
            (
                self.get_series_stats,
                SeriesStats,
                "Average, median, lowest and highest hour of one sensor over a period, and the "
                "change from the period before. Calibrated values are used when there are any.",
            ),
            (
                self.get_drift_events,
                DriftEvents,
                "Drift alerts in a period, with how far off each sensor was, and which way. Only "
                "calibrated sensors are checked.",
            ),
            (
                self.get_calibration,
                OneSensor,
                "How accurate a sensor's active calibration is: typical error before and after, "
                "width of its range and how often the range held the true value.",
            ),
            (
                self.explain_calibration,
                OneSensor,
                "Which inputs a sensor's calibration relies on, as shares of their total weight.",
            ),
            (
                self.get_compliance,
                ComplianceArgs,
                "Days over the WHO or EPA daily limit at each site, with the fewest and the most "
                "there could have been.",
            ),
            (
                self.query_readonly,
                Query,
                "For questions the other tools can't answer. One SELECT over these views, at most "
                f"{sql_guard.MAX_ROWS} rows: {VIEW_COLUMNS}.",
            ),
            (
                self.search_guidance,
                Guidance,
                "Official EPA advice for a category of air quality and a group of people.",
            ),
        ]
        return {
            call.__name__: _Tool(
                ToolSpec(call.__name__, description, arguments.model_json_schema()),
                arguments,
                call,
                self._db,
            )
            for call, arguments, description in tools
            if call != self.query_readonly or self._readonly is not None
        }

    async def _sensors(self) -> list[SensorOut]:
        return await network.list_sensors(self._db, self._workspace)

    async def _sensor(self, name: str) -> SensorOut:
        sensors = {s.name.casefold(): s for s in await self._sensors()}
        wanted = name.strip().casefold()
        if wanted in sensors:
            return sensors[wanted]
        close = get_close_matches(wanted, sensors, n=4, cutoff=0.4)
        names = ", ".join(sensors[c].name for c in close) or "none that is similar"
        raise ToolError(f"No sensor is called '{name}'. Similar names: {names}")

    async def list_sensors(self, args: ListSensors) -> ToolOutput:
        everything = [s for s in await self._sensors() if s.status != "retired"]
        keep: dict[str, Callable[[SensorOut], bool]] = {
            "any": lambda s: True,
            "drifting": lambda s: s.drifting,
            "offline": lambda s: not s.online,
            "uncalibrated": lambda s: not s.is_reference and s.calibration_id is None,
            "reference": lambda s: s.is_reference,
        }
        counts = {state: sum(map(test, everything)) for state, test in keep.items()}
        found = [
            s
            for s in everything
            if keep[args.state](s)
            and (args.pollutant is None or s.pollutant == args.pollutant)
            and (args.site is None or args.site.casefold() in s.site_name.casefold())
        ]
        rows = [
            {
                "name": s.name,
                "site": s.site_name,
                "pollutant": s.pollutant,
                "reference": s.is_reference,
                "calibrated": s.calibration_id is not None,
                "online": s.online,
                "drifting": s.drifting,
                "category_now": s.category,
                "category_average": _number(s.category_value),
                "category_average_hours": s.category_hours,
                "latest": s.latest
                and {
                    "time_utc": _stamp(s.latest.ts),
                    "value": _number(s.latest.value),
                    "low": _number(s.latest.lo),
                    "high": _number(s.latest.hi),
                    "unit": s.unit,
                },
            }
            for s in found[:MAX_LISTED]
        ]
        data = {
            "network": {
                "sensors": len(everything),
                "online": len(everything) - counts["offline"],
                **{k: v for k, v in counts.items() if k != "any"},
                "sites": len({s.site_id for s in everything}),
            },
            "matching": len(found),
            "sensors": rows,
        }
        table = [
            [s.name, s.site_name, s.category or "", "Drifting" if s.drifting else ""] for s in found
        ]
        return ToolOutput(
            data,
            f"Found {len(found)} sensor{'' if len(found) == 1 else 's'}",
            _table(["Sensor", "Site", "Category", "State"], table),
        )

    async def get_series_stats(self, args: SeriesStats) -> ToolOutput:
        start, end = args.bounds()
        sensor = await self._sensor(args.sensor)
        calibrated = sensor.calibration_id is not None
        load = readings.hourly_calibrated if calibrated else readings.hourly
        length = end - start
        frame = readings.one(await load(self._db, [sensor.id], start - length, end), sensor.id)
        now, before = frame.loc[frame.index >= start], frame.loc[frame.index < start]
        values = now["value"].dropna()
        if values.empty:
            raise ToolError(f"{sensor.name} has no readings from {start.date()} to {args.end}")
        hours = min(end, datetime.now(UTC)) - start
        data: dict[str, Any] = {
            "sensor": sensor.name,
            "unit": sensor.unit,
            "calibrated": calibrated,
            "reference_instrument": sensor.is_reference,
            "from": str(start.date()),
            "to": str((end - timedelta(days=1)).date()),
            "days": length.days,
            "hours_with_data": len(values),
            "share_of_hours_with_data": _number(len(values) / (hours / timedelta(hours=1)), 3),
            "mean": _number(values.mean()),
            "median": _number(values.median()),
            "lowest_hour": _number(values.min()),
            "highest_hour": _number(values.max()),
            "highest_at_utc": _stamp(pd.Timestamp(str(values.idxmax()))),
        }
        if calibrated:
            data["mean_range"] = {
                "low": _number(now["lo"].mean()),
                "high": _number(now["hi"].mean()),
            }
        earlier = before["value"].dropna()
        if len(earlier) >= len(values) / 2:
            change = values.mean() - earlier.mean()
            data["period_before"] = {
                "mean": _number(earlier.mean()),
                "change": _number(change),
                "change_share": _number(change / earlier.mean(), 3) if earlier.mean() else None,
            }
        step = max(1, len(now) // CHART_POINTS)
        points = now.reindex(columns=["value", "lo", "hi"]).resample(f"{step}h").mean()
        chart = {
            "kind": "line_chart",
            "title": sensor.name,
            "unit": sensor.unit,
            "points": [
                [ts.isoformat(), *(_number(v) for v in row)]
                for ts, row in zip(points.index, points.to_numpy(), strict=True)
            ],
        }
        return ToolOutput(data, f"Read {len(values):,} hours of {sensor.name}", chart)

    async def get_drift_events(self, args: DriftEvents) -> ToolOutput:
        start, end = args.bounds()
        query = (
            select(DriftEvent, Sensor.name, Sensor.unit, Site.name)
            .join(Sensor, Sensor.id == DriftEvent.sensor_id)
            .join(Site, Site.id == Sensor.site_id)
            .where(
                DriftEvent.workspace_id == self._workspace,
                DriftEvent.detected_at >= start,
                DriftEvent.detected_at < end,
            )
            .order_by(DriftEvent.detected_at.desc())
        )
        checked = select(func.count()).where(
            Calibration.workspace_id == self._workspace, Calibration.status == "active"
        )
        asked = await self._sensor(args.sensor) if args.sensor else None
        if asked:
            query = query.where(DriftEvent.sensor_id == asked.id)
            checked = checked.where(Calibration.sensor_id == asked.id)
        rows = (await self._db.execute(query)).all()
        events = []
        for event, sensor, unit, site in rows[:MAX_LISTED]:
            bias, level = event.details.get("bias"), event.details.get("reference_mean")
            item = {
                "sensor": sensor,
                "site": site,
                "day": str(event.detected_at.date()),
                "kind": event.kind,
                "acknowledged": event.acknowledged_at is not None,
            }
            if event.kind == "error_drift":
                item |= {
                    "weekly_error": _number(event.score),
                    "alert_above": _number(event.threshold),
                    "unit": unit,
                }
            if bias is not None and level:
                item |= {
                    "bias": _number(bias),
                    "reads_too": "low" if bias < 0 else "high",
                    "bias_share_of_level": _number(abs(bias) / level, 3),
                    "likely_cause": "the sensor"
                    if abs(bias) / level >= 0.1
                    else "unusual pollution or weather",
                }
            events.append(item)
        data = {
            "from": str(start.date()),
            "to": str((end - timedelta(days=1)).date()),
            "days": (end - start).days,
            "sensor": asked.name if asked else None,
            "sensors_checked": await self._db.scalar(checked),
            "events_found": len(rows),
            "sensors_affected": len({sensor for _, sensor, _, _ in rows}),
            "events": events,
        }
        table = [[e["sensor"], e["day"], e.get("likely_cause", "unknown")] for e in events]
        return ToolOutput(
            data,
            f"Found {len(rows)} drift alert{'' if len(rows) == 1 else 's'}",
            _table(["Sensor", "Day", "Likely cause"], table),
        )

    async def _card(self, name: str) -> tuple[SensorOut, Calibration, CalibrationCard]:
        sensor = await self._sensor(name)
        calibration = await self._db.scalar(
            select(Calibration).where(
                Calibration.workspace_id == self._workspace,
                Calibration.sensor_id == sensor.id,
                Calibration.status == "active",
            )
        )
        if calibration is None:
            why = "It is a reference" if sensor.is_reference else "It can be off by a lot"
            raise ToolError(f"{sensor.name} has no calibration. {why}.")
        return sensor, calibration, CalibrationCard.model_validate(calibration.model_card)

    async def get_calibration(self, args: OneSensor) -> ToolOutput:
        sensor, _, card = await self._card(args.sensor)
        before, after = card.baseline_metrics["rmse"], card.metrics["rmse"]
        test = card.windows["test"]
        data = {
            "sensor": sensor.name,
            "reference": card.reference,
            "method": card.algorithm,
            "unit": card.unit,
            "tested_on_hours": card.hours["test"],
            "tested_from": str(test[0].date()),
            "tested_to": str(test[1].date()),
            "typical_error": _number(after),
            "typical_error_with_a_simple_line_fit": _number(before),
            "error_removed_share": _number(1 - after / before, 3),
            "r2": _number(card.metrics.get("r2"), 3),
            "range_held_the_true_value_share": _number(card.uncertainty.get("coverage"), 3),
            "average_width_of_range": _number(card.uncertainty.get("mean_width")),
            "drifting_now": sensor.drifting,
        }
        rows = [
            ["Typical error", f"{after:.2f} {card.unit}"],
            ["With a simple line fit", f"{before:.2f} {card.unit}"],
            ["Method", card.algorithm],
        ]
        return ToolOutput(
            data, f"Read the calibration of {sensor.name}", _table(["Measure", "Value"], rows)
        )

    async def explain_calibration(self, args: OneSensor) -> ToolOutput:
        sensor, _, card = await self._card(args.sensor)
        total = sum(card.top_features.values()) or 1
        inputs = [
            {"input": name, "share": _number(weight / total, 3)}
            for name, weight in card.top_features.items()
        ]
        data = {"sensor": sensor.name, "method": card.algorithm, "inputs": inputs}
        rows = [[i["input"], f"{(i['share'] or 0) * 100:.0f}%"] for i in inputs]
        return ToolOutput(
            data, f"Read what {sensor.name} relies on", _table(["Input", "Share"], rows)
        )

    async def get_compliance(self, args: ComplianceArgs) -> ToolOutput:
        start, end = args.bounds()
        standard = network.get_standard(args.standard)
        result = await reporting.compliance(self._db, self._workspace, standard, start, end)
        rows = sorted(result.rows, key=lambda r: -r.exceedance_days)
        sites = [
            {
                "site": r.site_name,
                "pollutant": r.pollutant,
                "limit": r.limit,
                "unit": r.unit,
                "averaging": r.averaging,
                "days_with_data": r.days_with_data,
                "days_over": r.exceedance_days,
                "measured_by": r.basis,
                **(
                    {"range": "unknown, because the sensor has no calibration"}
                    if r.basis == "uncalibrated"
                    else {
                        "fewest_possible": r.exceedance_days_low,
                        "most_possible": r.exceedance_days_high,
                    }
                ),
            }
            for r in rows
        ]
        data = {
            "standard": standard.name,
            "from": str(start.date()),
            "to": str((end - timedelta(days=1)).date()),
            "days": (end - start).days,
            "total_days_over": sum(r.exceedance_days for r in rows),
            "sites_with_days_over": sum(r.exceedance_days > 0 for r in rows),
            "sites": sites,
        }
        table = [
            [
                r.site_name,
                r.pollutant,
                r.exceedance_days,
                "Unknown"
                if r.basis == "uncalibrated"
                else f"{r.exceedance_days_low} to {r.exceedance_days_high}",
            ]
            for r in rows
        ]
        return ToolOutput(
            data,
            f"Counted days over the limit at {len({r.site_id for r in rows})} sites",
            _table(["Site", "Pollutant", "Days over", "Could be"], table),
        )

    async def query_readonly(self, args: Query) -> ToolOutput:
        try:
            safe = sql_guard.check(args.sql)
        except sql_guard.UnsafeQuery as error:
            raise ToolError(str(error)) from error
        assert self._readonly is not None
        try:
            async with self._readonly.connect() as connection:
                # This role can read three views only, and they show one workspace's rows (ADR-005).
                await connection.execute(
                    text("SELECT set_config('app.workspace_id', :id, true)"),
                    {"id": str(self._workspace)},
                )
                # Sent as it is: a colon inside the model's SQL must not become a parameter.
                result = await connection.exec_driver_sql(safe)
                columns = list(result.keys())
                rows = [[_plain(v) for v in row] for row in result.all()]
        except DBAPIError as error:
            raise ToolError(f"The database refused the query: {error.orig}"[:300]) from error
        data = {"columns": columns, "rows": rows, "row_count": len(rows)}
        return ToolOutput(
            data,
            f"Queried the database, {len(rows)} row{'' if len(rows) == 1 else 's'}",
            _table(columns, rows),
        )

    async def search_guidance(self, args: Guidance) -> ToolOutput:
        found = advice.advise(args.category, args.pollutant, args.group)
        data = {
            "category": args.category,
            "group": args.group,
            "official_advice": found.lines,
            "sources": [s.title for s in found.sources],
        }
        return ToolOutput(data, "Looked up official EPA advice")


def _plain(value: Any) -> Any:
    if isinstance(value, datetime):
        return _stamp(value)
    if isinstance(value, float | Decimal):
        return round(float(value), 4)
    return value if value is None or isinstance(value, int | str | bool) else str(value)


def _table(head: list[str], rows: list[list[Any]]) -> dict[str, Any]:
    return {"kind": "table", "head": head, "rows": rows[:12], "more": max(len(rows) - 12, 0)}
