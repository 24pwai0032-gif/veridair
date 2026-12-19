"""Fill a database: ``python -m veridair_api.seed``.

It creates one account with a simulated demo workspace. ``--read-only`` lets that account look and
ask but change nothing, for a public demo. ``--research`` adds a workspace with the UCI dataset,
which is licensed for research only, so it is refused in production.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import secrets
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pandas as pd
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from veridair_ml import simulate
from veridair_ml.io import uci

from . import report, security
from .db.models import Membership, Sensor, User, Workspace
from .services import ingest, modelling
from .services.storage import LocalStore
from .settings import get_settings

EMAIL = "demo@example.com"
DEMO, RESEARCH = "demo", "research-uci"
DAYS, SEED = 150, 4
# Calibrate on the first 126 days, so the last weeks show how each calibration has held up.
DEMO_PAIRS = {
    "Campus PM-01": "Campus reference PM2.5",
    "Campus NO2-01": "Campus reference NO2",
    "Ring road PM-02": "Ring road reference PM2.5",
}
_UCI_SENSORS = {
    "s1_co": ("PT08.S1 (CO)", "co", "raw", False),
    "s2_nmhc": ("PT08.S2 (NMHC)", "nmhc", "raw", False),
    "s3_nox": ("PT08.S3 (NOx)", "nox", "raw", False),
    "s4_no2": ("PT08.S4 (NO2)", "no2", "raw", False),
    "s5_o3": ("PT08.S5 (O3)", "o3", "raw", False),
    "co_gt": ("Reference CO", "co", "mg/m3", True),
    "no2_gt": ("Reference NO2", "no2", "ug/m3", True),
}


def uci_csv(folder: Path) -> pd.DataFrame:
    """The UCI file in Veridair's upload format."""
    raw = uci.load(folder)
    parts = []
    for column, (name, pollutant, unit, reference) in _UCI_SENSORS.items():
        part = raw[["temp_c", "rh_pct"]].assign(
            sensor=name, value=raw[column], pollutant=pollutant, unit=unit, reference=reference
        )
        parts.append(part)
    frame: pd.DataFrame = pd.concat(parts).rename_axis("timestamp").reset_index()
    # The paper names only "an Italian city", so the position is the centre of Italy.
    frame["site"], frame["lat"], frame["lon"] = "Italian city (UCI 360)", 42.5, 12.5
    return frame


async def _workspace(
    db: AsyncSession, user: User, name: str, slug: str, notice: str, role: str = "owner"
) -> UUID:
    await db.execute(delete(Workspace).where(Workspace.slug == slug))
    workspace = Workspace(name=name, slug=slug, data_notice=notice, public_status=slug == DEMO)
    db.add(workspace)
    await db.flush()
    db.add(Membership(user_id=user.id, workspace_id=workspace.id, role=role))
    await db.commit()
    return workspace.id


async def _load(
    db: AsyncSession,
    engine: AsyncEngine,
    store: LocalStore,
    workspace_id: UUID,
    frame: pd.DataFrame,
    sentinel: float | None = None,
) -> dict[str, UUID]:
    key = f"{workspace_id}/uploads/{uuid4()}.csv"
    frame.to_csv(store.new(key), index=False)

    async def quiet(stage: str, progress: float) -> None:
        return None

    result = await ingest.ingest_csv(db, engine, store, workspace_id, key, sentinel, quiet)
    print(f"  {result['readings']:,} readings from {result['sensors']} sensors")
    rows = await db.scalars(select(Sensor).where(Sensor.workspace_id == workspace_id))
    return {s.name: s.id for s in rows}


async def _calibrate(
    db: AsyncSession, store: LocalStore, workspace_id: UUID, pair: tuple[UUID, UUID], end: Any
) -> None:
    calibration = await modelling.calibrate(
        db, store, workspace_id, *pair, None, end, 0.9, lambda stage, share: None
    )
    events = await modelling.check_drift(db, store, calibration)
    rmse = calibration.model_card["metrics"]["rmse"]
    print(f"  {calibration.algorithm}: RMSE {rmse:.2f}, {events} drift events")


async def _compare(
    db: AsyncSession,
    workspace_id: UUID,
    target: UUID,
    features: list[UUID],
    bands: str,
    periods: tuple[str, str],
) -> None:
    run = await modelling.train_classifier(
        db, workspace_id, None, target, features, bands, *periods, lambda stage, share: None
    )
    scores = {name: round(r["macro_f1"], 2) for name, r in run.result["reports"].items()}
    print(f"  Classifier macro-F1: {scores}")


async def main(research: bool, read_only: bool = False) -> None:
    settings = get_settings()
    if research and settings.environment == "prod":
        raise SystemExit("The UCI data is licensed for research only, so it can't be loaded here")
    engine = create_async_engine(settings.database_url)
    store = LocalStore(settings.object_store_path)
    async with async_sessionmaker(engine, expire_on_commit=False)() as db:
        password = os.environ.get("DEMO_PASSWORD") or secrets.token_urlsafe(12)
        user = await db.scalar(select(User).where(User.email == EMAIL))
        if user is None:
            user = User(email=EMAIL, name="Demo user", password_hash="")
            db.add(user)
        user.password_hash = security.hash_password(password)
        await db.flush()

        print("Simulated demo network")
        role = "viewer" if read_only else "owner"
        workspace = await _workspace(db, user, "Demo network", DEMO, simulate.NOTICE, role)
        now = datetime.now(UTC)
        frame = simulate.network_csv(simulate.demo_sites(), now, DAYS, SEED)
        frame["timezone"] = "Asia/Karachi"
        sensors = await _load(db, engine, store, workspace, frame)
        until = now - pd.Timedelta(days=DAYS - 126)
        for sensor, reference in DEMO_PAIRS.items():
            await _calibrate(db, store, workspace, (sensors[sensor], sensors[reference]), until)
        campus = [sensors["Campus PM-01"], sensors["Campus NO2-01"]]
        tune, test = (str((now - pd.Timedelta(days=d)).date()) for d in (48, 24))
        target = sensors["Campus reference PM2.5"]
        await _compare(db, workspace, target, campus, "tertile", (tune, test))

        last = now.date().replace(day=1) - timedelta(days=1)
        await report.build(db, store, workspace, last.replace(day=1), last, "en")
        print("  Last month's report")

        if research:
            print("UCI Air Quality, research use only")
            notice = "UCI Air Quality dataset, 2004 to 2005. Research use only."
            workspace = await _workspace(db, user, "UCI research", RESEARCH, notice)
            sensors = await _load(
                db, engine, store, workspace, uci_csv(Path("data/raw")), uci.SENTINEL
            )
            pair = (sensors["PT08.S1 (CO)"], sensors["Reference CO"])
            end = pd.Timestamp("2004-09-01", tz="UTC")
            await _calibrate(db, store, workspace, pair, end)
            signals = [i for name, i in sensors.items() if name.startswith("PT08")]
            target, periods = sensors["Reference NO2"], ("2004-11-01", "2005-01-01")
            await _compare(db, workspace, target, signals, "standard", periods)
    await engine.dispose()
    print(f"Sign in as {EMAIL} with password {password}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--research", action="store_true", help="also load the UCI dataset")
    parser.add_argument(
        "--read-only", action="store_true", help="the account can't change anything"
    )
    asyncio.run(main(**vars(parser.parse_args())))
