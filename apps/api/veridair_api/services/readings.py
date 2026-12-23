"""Reads and writes on the time-series tables. Callers pass sensors they have already checked."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from uuid import UUID

import numpy as np
import pandas as pd
from sqlalchemy import bindparam, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from veridair_ml.cleaning import isolated_spikes

from ..schemas import Resolution, SeriesPoint
from .downsample import lttb

MAX_POINTS = 2000


def pick_resolution(start: datetime, end: datetime) -> Resolution:
    days = (end - start) / timedelta(days=1)
    return "raw" if days <= 14 else "1h" if days <= 180 else "1d"


_SERIES = {
    (False, "raw"): """
        SELECT ts, value, NULL::float AS lo, NULL::float AS hi, quality_flag AS flag
        FROM readings WHERE sensor_id = :id AND ts >= :start AND ts < :end ORDER BY ts""",
    (False, "1h"): """
        SELECT bucket AS ts, avg AS value, NULL::float AS lo, NULL::float AS hi, worst_flag AS flag
        FROM readings_1h WHERE sensor_id = :id AND bucket >= :start AND bucket < :end
        ORDER BY bucket""",
    (False, "1d"): """
        SELECT bucket AS ts, avg AS value, NULL::float AS lo, NULL::float AS hi, worst_flag AS flag
        FROM readings_1d WHERE sensor_id = :id AND bucket >= :start AND bucket < :end
        ORDER BY bucket""",
    (True, "raw"): """
        SELECT ts, value, lo, hi, 0 AS flag
        FROM calibrated_readings
        WHERE sensor_id = :id AND ts >= :start AND ts < :end ORDER BY ts""",
    (True, "1d"): """
        SELECT time_bucket('1 day', ts) AS ts, avg(value) AS value, avg(lo) AS lo, avg(hi) AS hi,
               0 AS flag
        FROM calibrated_readings WHERE sensor_id = :id AND ts >= :start AND ts < :end
        GROUP BY 1 ORDER BY 1""",
}
_SERIES[(True, "1h")] = _SERIES[(True, "raw")]  # calibrated values are already hourly
_STEP = {"1h": timedelta(hours=1), "1d": timedelta(days=1)}


async def series(
    db: AsyncSession,
    sensor_id: UUID,
    start: datetime,
    end: datetime,
    resolution: Resolution,
    calibrated: bool,
) -> tuple[list[SeriesPoint], bool]:
    """At most MAX_POINTS points. A gap comes back as one point with no value."""
    rows = (
        await db.execute(
            text(_SERIES[(calibrated, resolution)]), {"id": sensor_id, "start": start, "end": end}
        )
    ).all()
    if not rows:
        return [], False
    times = np.array([r.ts.timestamp() for r in rows])
    steps = np.diff(times)
    if resolution in _STEP:
        usual = np.full(len(steps), _STEP[resolution].total_seconds())
    else:
        # A sensor can change its pace: a live one has hourly history, then every 15 minutes.
        nearby = pd.Series(steps).rolling(25, center=True, min_periods=1)
        usual = nearby.median().to_numpy()
    gaps = np.flatnonzero(steps > usual * 1.5)

    points: list[SeriesPoint] = []
    boundaries = {int(i) for i in gaps}
    budget = MAX_POINTS - min(len(boundaries), MAX_POINTS // 4)
    values = np.array([np.nan if r.value is None else r.value for r in rows], dtype=float)
    keep = lttb(times, values, budget)
    previous = -1
    for i in keep:
        row = rows[i]
        crossed = next((g for g in range(previous, int(i)) if g in boundaries), None)
        if previous >= 0 and crossed is not None and len(points) < MAX_POINTS - 1:
            middle = (times[crossed] + times[crossed + 1]) / 2
            points.append(SeriesPoint(t=datetime.fromtimestamp(middle, UTC), value=None, flag=3))
        points.append(SeriesPoint(t=row.ts, value=row.value, lo=row.lo, hi=row.hi, flag=row.flag))
        previous = int(i)
    return points[:MAX_POINTS], len(keep) < len(rows)


async def hourly(
    db: AsyncSession, sensor_ids: Sequence[UUID], start: datetime | None, end: datetime | None
) -> pd.DataFrame:
    """Hourly value, temp_c and rh_pct with a (sensor_id, ts) index, in UTC.

    A low-cost sensor's lone spikes come back empty. One fault can outweigh weeks of normal hours
    in a model's error, or push a clean day over a limit. Real peaks stay, and the chart shows both.
    """
    query = text("""
        SELECT r.sensor_id, time_bucket('1 hour', r.ts) AS ts, avg(r.value) AS value,
               avg(r.temp_c) AS temp_c, avg(r.rh_pct) AS rh_pct,
               CASE WHEN s.is_reference THEN 0 ELSE max(r.quality_flag) END AS flag
        FROM readings r JOIN sensors s ON s.id = r.sensor_id
        WHERE r.sensor_id IN :ids
          AND (cast(:start AS timestamptz) IS NULL OR r.ts >= :start)
          AND (cast(:end AS timestamptz) IS NULL OR r.ts < :end)
        GROUP BY 1, 2, s.is_reference ORDER BY 1, 2
    """).bindparams(bindparam("ids", expanding=True))
    rows = (await db.execute(query, {"ids": list(sensor_ids), "start": start, "end": end})).all()
    frame = _indexed(rows, ["value", "temp_c", "rh_pct", "flag"])
    for sensor_id in frame.index.unique(level=0):
        own = one(frame, sensor_id).asfreq("h")
        spikes = own.index[isolated_spikes(own["value"], own["flag"])]
        frame.loc[(sensor_id, spikes), "value"] = np.nan
    return frame.drop(columns="flag")


async def hourly_calibrated(
    db: AsyncSession, sensor_ids: Sequence[UUID], start: datetime | None, end: datetime | None
) -> pd.DataFrame:
    query = text("""
        SELECT sensor_id, ts, value, lo, hi FROM calibrated_readings
        WHERE sensor_id IN :ids
          AND (cast(:start AS timestamptz) IS NULL OR ts >= :start)
          AND (cast(:end AS timestamptz) IS NULL OR ts < :end)
        ORDER BY 1, 2
    """).bindparams(bindparam("ids", expanding=True))
    rows = (await db.execute(query, {"ids": list(sensor_ids), "start": start, "end": end})).all()
    return _indexed(rows, ["value", "lo", "hi"])


def _indexed(rows: Sequence[Any], columns: list[str]) -> pd.DataFrame:
    frame = pd.DataFrame(rows, columns=["sensor_id", "ts", *columns])
    frame["ts"] = pd.to_datetime(frame["ts"], utc=True)
    return frame.set_index(["sensor_id", "ts"]).astype(float)


def one(frame: pd.DataFrame, sensor_id: UUID) -> pd.DataFrame:
    """One sensor's rows with a plain time index; empty when there are none."""
    if sensor_id in frame.index.get_level_values(0):
        return cast(pd.DataFrame, frame.xs(sensor_id, level=0))
    return frame.iloc[0:0].droplevel(0)


def _records(frame: pd.DataFrame, columns: list[str]) -> list[tuple[Any, ...]]:
    clean = frame[columns].astype(object).where(frame[columns].notna(), None)
    times = pd.DatetimeIndex(frame.index).to_pydatetime()
    return [(ts, *row) for ts, row in zip(times, clean.itertuples(index=False), strict=True)]


async def take_turn(db: AsyncSession, workspace_id: UUID) -> None:
    """Jobs that write one network's readings take turns. Otherwise each can wait for the other.

    The turn ends with the transaction.
    """
    await db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:workspace, 0))"),
        {"workspace": str(workspace_id)},
    )


async def _copy(
    db: AsyncSession, table: str, columns: list[str], records: list[tuple[Any, ...]]
) -> None:
    """COPY into a temporary table, then upsert. Far faster than row-by-row inserts."""
    raw = (await (await db.connection()).get_raw_connection()).driver_connection
    if raw is None:
        raise RuntimeError("No database connection")
    names = ", ".join(columns)
    updates = ", ".join(f"{c} = excluded.{c}" for c in columns if c not in ("sensor_id", "ts"))
    await db.execute(
        text(f"CREATE TEMP TABLE incoming (LIKE {table} INCLUDING DEFAULTS) ON COMMIT DROP")
    )
    await raw.copy_records_to_table("incoming", records=records, columns=columns)
    await db.execute(
        text(
            f"INSERT INTO {table} ({names}) SELECT {names} FROM incoming "
            f"ON CONFLICT (sensor_id, ts) DO UPDATE SET {updates}"
        )
    )
    await db.execute(text("DROP TABLE incoming"))


async def save_readings(db: AsyncSession, sensor_id: UUID, frame: pd.DataFrame) -> int:
    values = ["value", "raw_value", "temp_c", "rh_pct", "quality_flag"]
    frame = frame.astype({"quality_flag": int})
    records = [(ts, sensor_id, *rest) for ts, *rest in _records(frame, values)]
    await _copy(db, "readings", ["ts", "sensor_id", *values], records)
    return len(records)


async def save_calibrated(
    db: AsyncSession, sensor_id: UUID, calibration_id: UUID, frame: pd.DataFrame
) -> int:
    frame = frame.dropna(subset=["value"])
    records = [
        (ts, sensor_id, *rest, calibration_id)
        for ts, *rest in _records(frame, ["value", "lo", "hi"])
    ]
    await _copy(
        db,
        "calibrated_readings",
        ["ts", "sensor_id", "value", "lo", "hi", "calibration_id"],
        records,
    )
    return len(records)


async def refresh_aggregates(engine: AsyncEngine, start: datetime, end: datetime) -> None:
    """Rebuild the hourly and daily roll-ups for a range.

    The scheduled refresh only covers recent days, so without this an upload of older data would
    be stored but missing from every chart longer than two weeks.
    """
    first = start.astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    last = end.astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    last += timedelta(days=2)
    async with engine.connect() as connection:
        autocommit = await connection.execution_options(isolation_level="AUTOCOMMIT")
        raw = (await autocommit.get_raw_connection()).driver_connection
        if raw is None:
            raise RuntimeError("No database connection")
        for view in ("readings_1h", "readings_1d"):
            await raw.execute(
                f"CALL refresh_continuous_aggregate('{view}', "
                f"'{first.isoformat()}'::timestamptz, '{last.isoformat()}'::timestamptz)"
            )
