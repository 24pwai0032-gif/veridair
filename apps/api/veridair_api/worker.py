"""Background worker. Run with ``arq veridair_api.worker.WorkerSettings``."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from functools import wraps
from typing import Any
from uuid import UUID

from arq import cron
from arq.connections import RedisSettings
from sqlalchemy import select
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from .db.models import Calibration, Dataset
from .jobs import Reporter
from .services import ingest, modelling
from .services.modelling import JobError
from .services.sources import SourceError
from .services.storage import LocalStore
from .settings import Settings, get_settings

log = logging.getLogger("veridair.worker")
Task = Callable[..., Awaitable[None]]


@dataclass
class Work:
    """What every job needs."""

    db: AsyncSession
    engine: AsyncEngine
    store: LocalStore
    settings: Settings
    report: Reporter


def job(function: Callable[..., Awaitable[tuple[dict[str, Any], str]]]) -> Task:
    """Track a job from start to finish. Users see written messages, never a stack trace."""

    @wraps(function)
    async def run(ctx: dict[str, Any], *, job_id: UUID, **arguments: Any) -> None:
        sessions: async_sessionmaker[AsyncSession] = ctx["sessions"]
        report = Reporter(sessions, ctx["redis"], job_id)
        await report.start()
        try:
            async with sessions() as db:
                work = Work(db, ctx["engine"], ctx["store"], ctx["settings"], report)
                result, message = await function(work, job_id=job_id, **arguments)
        except (JobError, SourceError) as error:
            await report.fail(str(error))
        except Exception:
            log.exception("Job %s (%s) failed", job_id, function.__name__)
            await report.fail("Something went wrong on our side. The error has been logged.")
        else:
            await report.succeed(result, message)

    return run


@job
async def ingest_dataset(
    work: Work, *, job_id: UUID, dataset_id: UUID, sentinel: float | None
) -> tuple[dict[str, Any], str]:
    dataset = await work.db.get_one(Dataset, dataset_id)
    result = await ingest.ingest_csv(
        work.db,
        work.engine,
        work.store,
        dataset.workspace_id,
        dataset.object_key,
        sentinel,
        work.report.update,
    )
    return result, f"Saved {result['readings']:,} readings from {result['sensors']} sensors"


@job
async def ingest_openaq(
    work: Work, *, job_id: UUID, workspace_id: UUID, location_ids: list[int], days: int
) -> tuple[dict[str, Any], str]:
    result = await ingest.ingest_openaq(
        work.db,
        work.engine,
        work.store,
        workspace_id,
        work.settings.openaq_api_key,
        location_ids,
        days,
        work.report.update,
    )
    return result, f"Saved {result['readings']:,} readings from {result['sensors']} sensors"


@job
async def calibrate_sensor(
    work: Work, *, job_id: UUID, workspace_id: UUID, sensor_id: UUID, **options: Any
) -> tuple[dict[str, Any], str]:
    calibration = await modelling.calibrate(
        work.db,
        work.store,
        workspace_id,
        sensor_id,
        options["reference_sensor_id"],
        options["trained_from"],
        options["trained_to"],
        options["confidence"],
        work.report.from_thread(),
    )
    await work.report.update("Check drift", 0.95)
    await modelling.check_drift(work.db, work.store, calibration)
    card = calibration.model_card
    change = 1 - card["metrics"]["rmse"] / card["baseline_metrics"]["rmse"]
    compared = f"{abs(change):.0%} {'lower' if change >= 0 else 'higher'}"
    return (
        {"calibration_id": str(calibration.id), "sensor_id": str(sensor_id)},
        f"{calibration.algorithm} chosen. Its error is {compared} than a simple linear fit.",
    )


@job
async def train_classifier(
    work: Work, *, job_id: UUID, workspace_id: UUID, **options: Any
) -> tuple[dict[str, Any], str]:
    run = await modelling.train_classifier(
        work.db, workspace_id, job_id, progress=work.report.from_thread(), **options
    )
    score = run.result["reports"]["K-NN"]["macro_f1"]
    return {"run_id": str(run.id)}, f"K-NN macro-F1 on the test period: {score:.2f}"


async def check_all_drift(ctx: dict[str, Any]) -> None:
    async with ctx["sessions"]() as db:
        active = (await db.scalars(select(Calibration).where(Calibration.status == "active"))).all()
        for calibration in active:
            try:
                await modelling.check_drift(db, ctx["store"], calibration)
            except Exception:
                await db.rollback()
                log.exception("Drift check failed for calibration %s", calibration.id)


async def refresh_openaq(ctx: dict[str, Any]) -> None:
    settings: Settings = ctx["settings"]
    if not settings.openaq_api_key:
        return

    async def quiet(stage: str, progress: float) -> None:
        return None

    async with ctx["sessions"]() as db:
        for workspace_id, locations in (await ingest.linked_locations(db)).items():
            try:
                await ingest.ingest_openaq(
                    db,
                    ctx["engine"],
                    ctx["store"],
                    workspace_id,
                    settings.openaq_api_key,
                    locations,
                    2,
                    quiet,
                )
            except Exception:
                await db.rollback()
                log.exception("OpenAQ refresh failed for workspace %s", workspace_id)


async def startup(ctx: dict[str, Any]) -> None:
    settings = get_settings()
    ctx["settings"] = settings
    ctx["engine"] = create_async_engine(settings.database_url, pool_size=4, pool_pre_ping=True)
    ctx["sessions"] = async_sessionmaker(ctx["engine"], expire_on_commit=False)
    ctx["store"] = LocalStore(settings.object_store_path)


async def shutdown(ctx: dict[str, Any]) -> None:
    await ctx["engine"].dispose()


class WorkerSettings:
    functions = [ingest_dataset, ingest_openaq, calibrate_sensor, train_classifier]  # noqa: RUF012
    cron_jobs = [  # noqa: RUF012
        cron(refresh_openaq, minute=12),
        cron(check_all_drift, hour=3, minute=30),
    ]
    on_startup = startup
    on_shutdown = shutdown
    redis_settings = RedisSettings.from_dsn(get_settings().redis_url)
    job_timeout = 1800
    max_jobs = 2
    max_tries = 2
    keep_result = 0
