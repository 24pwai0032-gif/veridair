"""Background worker. Run with ``arq veridair_api.worker.WorkerSettings``."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from functools import wraps
from typing import Any
from uuid import UUID

from arq import cron
from arq.connections import ArqRedis
from arq.typing import WorkerCoroutine
from arq.worker import Retry, create_worker
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from veridair_agents.llm import LLMClient, LLMError, create_client

from . import report
from .connections import queue_settings
from .db.models import Calibration, Dataset, Job, Report
from .jobs import Reporter
from .schemas import Language
from .services import ingest, live, modelling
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
async def ingest_airgradient(
    work: Work,
    *,
    job_id: UUID,
    workspace_id: UUID,
    location_ids: list[int],
    days: int,
    timezone: str | None,
) -> tuple[dict[str, Any], str]:
    result = await live.add(
        work.db,
        work.engine,
        work.store,
        workspace_id,
        location_ids,
        days,
        timezone,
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


def _writer(settings: Settings) -> LLMClient | None:
    """A language model for the report's summary, when one is set up."""
    if settings.llm_provider == "fake":
        return None
    try:
        return create_client(settings.llm_provider, settings.llm_model, settings.llm_api_key)
    except LLMError as error:
        log.warning("Reports use the fixed summary: %s", error)
        return None


@job
async def build_report(
    work: Work,
    *,
    job_id: UUID,
    workspace_id: UUID,
    period_start: date,
    period_end: date,
    language: Language,
) -> tuple[dict[str, Any], str]:
    await work.report.update("Write", 0.2)
    made = await report.build(
        work.db,
        work.store,
        workspace_id,
        period_start,
        period_end,
        language,
        _writer(work.settings),
    )
    return {"report_id": str(made.id)}, "The report is ready"


async def monthly_reports(ctx: dict[str, Any], today: date | None = None) -> None:
    """Last month's report for every workspace that has readings and doesn't have one yet.

    A finished job marks the month, so a report that somebody deletes stays deleted.
    """
    end = (today or datetime.now(UTC).date()).replace(day=1) - timedelta(days=1)
    start = end.replace(day=1)
    async with ctx["sessions"]() as db:
        waiting = await db.scalars(
            text("""
                SELECT w.id FROM workspaces w
                WHERE EXISTS (SELECT 1 FROM sensors s JOIN readings_1h a ON a.sensor_id = s.id
                              WHERE s.workspace_id = w.id AND a.bucket >= :start
                                AND a.bucket < :after)
                  AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.workspace_id = w.id
                                    AND r.period_start = :first AND r.period_end = :last)
                  AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.workspace_id = w.id
                                    AND j.kind = 'monthly_report'
                                    AND j.result->>'month' = :month)
            """),
            {
                "start": datetime.combine(start, time(), UTC),
                "after": datetime.combine(end, time(), UTC) + timedelta(days=1),
                "first": start,
                "last": end,
                "month": f"{start:%Y-%m}",
            },
        )
        for workspace_id in waiting.all():
            try:
                language = await db.scalar(
                    select(Report.language)
                    .where(Report.workspace_id == workspace_id)
                    .order_by(Report.created_at.desc())
                    .limit(1)
                )
                writer = _writer(ctx["settings"])
                made = await report.build(
                    db, ctx["store"], workspace_id, start, end, language or "en", writer
                )
                db.add(
                    Job(
                        workspace_id=workspace_id,
                        kind="monthly_report",
                        status="succeeded",
                        progress=1,
                        result={"report_id": str(made.id), "month": f"{start:%Y-%m}"},
                        finished_at=datetime.now(UTC),
                    )
                )
                await db.commit()
            except Exception:
                await db.rollback()
                log.exception("The monthly report failed for workspace %s", workspace_id)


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


async def refresh_live(ctx: dict[str, Any]) -> bool:
    """New readings for every sensor on AirGradient's map. It publishes 15-minute averages.

    False when the map didn't answer.
    """
    answered = True
    async with ctx["sessions"]() as db:
        for workspace_id, linked in (await live.feeds(db)).items():
            try:
                await live.refresh(db, ctx["engine"], ctx["store"], workspace_id, linked)
            except SourceError as error:
                await db.rollback()
                log.warning("No live readings: %s", error)
                answered = False
            except Exception:
                await db.rollback()
                log.exception("Live readings failed for workspace %s", workspace_id)
    return answered


def spaced(
    function: Callable[[dict[str, Any]], Awaitable[bool | None]], minutes: int
) -> WorkerCoroutine:
    """A scheduled job that works at most once in this many minutes.

    When a computer wakes up, arq starts every run it slept through, one right after another. The
    first one is enough. One that returns False doesn't count, and tries again in a minute, because
    just after waking up there is often no internet yet.
    """

    @wraps(function)
    async def run(ctx: dict[str, Any], *_: Any, **__: Any) -> None:
        key = f"veridair:ran:{function.__name__}"
        if not await ctx["redis"].set(key, 1, nx=True, ex=minutes * 60):
            return
        if await function(ctx) is False:
            await ctx["redis"].delete(key)
            raise Retry(defer=60)

    return run


async def startup(ctx: dict[str, Any]) -> None:
    settings = get_settings()
    ctx["settings"] = settings
    ctx["engine"] = create_async_engine(settings.database_url, pool_size=4, pool_pre_ping=True)
    ctx["sessions"] = async_sessionmaker(ctx["engine"], expire_on_commit=False)
    ctx["store"] = LocalStore(settings.object_store_path)


async def shutdown(ctx: dict[str, Any]) -> None:
    await ctx["engine"].dispose()


async def run_here(queue: ArqRedis, **options: Any) -> None:
    """Be the worker in this process, until cancelled or, with ``burst``, until the queue is empty.

    arq's own ``close`` doesn't fit: it needs a signal that Windows lacks, and closes the queue.
    """
    settings: Any = WorkerSettings
    worker = create_worker(settings, redis_pool=queue, handle_signals=False, **options)
    try:
        await worker.async_run()
    except Exception:
        log.exception("The worker stopped")
        raise
    finally:
        for task in worker.tasks.values():
            task.cancel()
        await asyncio.gather(*worker.tasks.values(), return_exceptions=True)
        if "engine" in worker.ctx:
            await shutdown(worker.ctx)


class WorkerSettings:
    functions = [  # noqa: RUF012
        ingest_dataset,
        ingest_openaq,
        ingest_airgradient,
        calibrate_sensor,
        train_classifier,
        build_report,
    ]
    cron_jobs = [  # noqa: RUF012
        cron(spaced(refresh_openaq, 30), minute=12),
        cron(spaced(refresh_live, 12), minute={2, 17, 32, 47}, run_at_startup=True, max_tries=5),
        # At startup too, because a laptop sleeps at night
        cron(spaced(check_all_drift, 60), hour=3, minute=30, run_at_startup=True),
        cron(spaced(monthly_reports, 60), day=1, hour=4, minute=15, run_at_startup=True),
    ]
    on_startup = startup
    on_shutdown = shutdown
    redis_settings = queue_settings(get_settings().redis_url)
    job_timeout = 1800
    max_jobs = 2
    max_tries = 2
    keep_result = 0
