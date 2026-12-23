"""How well calibration works in real air. The README's last result comes from here.

It needs the readings of the live version, so start that once first (live.cmd or make live). Then
it pretends that the data ended earlier, once for each of the last twelve weeks. Each time it trains
the calibrations again, and tests them on the last hours before that day, which they have never
seen. Weeks without readings from the official monitor add nothing: their last hours are the same.
"""

from __future__ import annotations

import argparse
import asyncio
from datetime import UTC, datetime

import joblib
import pandas as pd
from live import HOME, Database
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from veridair_api.db.models import Calibration, Workspace
from veridair_api.seed import HAMPTON
from veridair_api.services import readings
from veridair_ml.calibrate import CalibrationConfig, fit_calibration

Pair = tuple[CalibrationConfig, pd.DataFrame, pd.Series]


async def load(url: str) -> list[Pair]:
    """For each calibrated sensor its settings, its inputs and the reference, hour by hour."""
    engine = create_async_engine(url)
    pairs = []
    async with async_sessionmaker(engine)() as db:
        active = await db.scalars(
            select(Calibration)
            .join(Workspace, Workspace.id == Calibration.workspace_id)
            .where(Workspace.slug == HAMPTON, Calibration.status == "active")
        )
        for calibration in active.all():
            saved = joblib.load(HOME / "objects" / str(calibration.object_key))
            signals, config = saved["signals"], saved["config"]
            reference = calibration.reference_sensor_id
            hours = await readings.hourly(db, [*signals.values(), reference], None, None)
            weather = readings.one(hours, signals[config.primary])[["temp_c", "rh_pct"]]
            values = {name: readings.one(hours, i)["value"] for name, i in signals.items()}
            inputs = weather.join(pd.DataFrame(values), how="outer").asfreq("h")
            pairs.append((config, inputs, readings.one(hours, reference)["value"]))
    await engine.dispose()
    return pairs


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--until", default=str(datetime.now(UTC).date()), help="YYYY-MM-DD, in UTC")
    parser.add_argument("--weeks", type=int, default=12)
    options = parser.parse_args()

    database = Database(HOME)
    database.start()  # or use it as it is, when the live version is running
    try:
        pairs = asyncio.run(load(database.urls()["DATABASE_URL"]))
    finally:
        if database.server is not None:
            database.stop()

    rows = []
    for end in pd.date_range(end=options.until, periods=options.weeks, freq="7D", tz="UTC"):
        for config, inputs, reference in pairs:
            card = fit_calibration(inputs[inputs.index < end], reference, config).card
            rows.append(
                {
                    "tested from": card.windows["test"][0].date(),
                    "to": card.windows["test"][1].date(),
                    "hours": card.hours["test"],
                    "calibrated": card.metrics["rmse"],
                    "line": card.baseline_metrics["rmse"],
                    "sensor": (card.sensor_metrics or {})["rmse"],
                    "in range": card.uncertainty["coverage"],
                }
            )
    table = pd.DataFrame(rows).groupby(["tested from", "to"]).mean()
    table.loc[("average", ""), :] = table.mean()
    print(f"RMSE in µg/m³ and share of true values in range. Average of {len(pairs)} sensors.")
    print(table.round(2).to_string())


if __name__ == "__main__":
    main()
