"""Background jobs: queue them, report progress, and stream that progress to a browser."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from arq.connections import ArqRedis
from redis.asyncio import Redis
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from .db.models import Job
from .schemas import JobOut

FINAL = ("succeeded", "failed")
HEARTBEAT_SECONDS = 15


def _channel(job_id: UUID) -> str:
    return f"job:{job_id}"


async def enqueue(
    db: AsyncSession, queue: ArqRedis, workspace_id: UUID, kind: str, /, **arguments: Any
) -> UUID:
    """Save the job, then queue it. The row is committed first, so the worker always finds it."""
    job = Job(workspace_id=workspace_id, kind=kind)
    db.add(job)
    await db.commit()
    await queue.enqueue_job(kind, job_id=job.id, _job_id=str(job.id), **arguments)
    return job.id


async def close_unfinished(sessions: async_sessionmaker[AsyncSession]) -> None:
    """An in-memory queue is gone after a restart, so jobs it held will never finish."""
    async with sessions() as db:
        await db.execute(
            update(Job)
            .where(Job.status.not_in(FINAL))
            .values(
                status="failed",
                message="Veridair was closed before this finished. Start it again.",
                finished_at=datetime.now(UTC),
            )
        )
        await db.commit()


class Reporter:
    """Writes a job's progress to the database and tells anyone watching."""

    def __init__(
        self, sessions: async_sessionmaker[AsyncSession], redis: Redis, job_id: UUID
    ) -> None:
        self._sessions, self._redis, self._job_id = sessions, redis, job_id
        self._loop = asyncio.get_running_loop()

    async def _write(self, **values: Any) -> None:
        async with self._sessions() as db:
            row = await db.scalar(
                update(Job).where(Job.id == self._job_id).values(**values).returning(Job)
            )
            await db.commit()
        if row is not None:
            payload = JobOut.model_validate(row).model_dump_json()
            await self._redis.publish(_channel(self._job_id), payload)

    async def start(self) -> None:
        await self._write(status="running", progress=0.0, finished_at=None)

    async def update(self, stage: str, progress: float, message: str | None = None) -> None:
        await self._write(stage=stage, progress=min(progress, 1.0), message=message)

    async def succeed(self, result: dict[str, Any], message: str) -> None:
        await self._write(
            status="succeeded",
            progress=1.0,
            stage="Done",
            message=message,
            result=result,
            finished_at=datetime.now(UTC),
        )

    async def fail(self, message: str) -> None:
        await self._write(status="failed", message=message, finished_at=datetime.now(UTC))

    def from_thread(self) -> Callable[[str, float], None]:
        """A progress callback for code in a worker thread. On the event loop it would deadlock."""

        def report(stage: str, progress: float) -> None:
            if stage != "Done":  # only succeed() may finish a job
                asyncio.run_coroutine_threadsafe(
                    self.update(stage, progress * 0.9), self._loop
                ).result(timeout=30)

        return report


async def events(
    sessions: async_sessionmaker[AsyncSession], redis: Redis, job_id: UUID
) -> AsyncIterator[str]:
    """Server-sent events until the job ends.

    It subscribes before reading the current state, so an update can't slip in between.
    """
    pubsub = redis.pubsub()
    await pubsub.subscribe(_channel(job_id))
    try:
        async with sessions() as db:
            job = await db.scalar(select(Job).where(Job.id == job_id))
        if job is None:
            return
        state = JobOut.model_validate(job)
        yield f"event: job\ndata: {state.model_dump_json()}\n\n"
        while state.status not in FINAL:
            message = await pubsub.get_message(
                ignore_subscribe_messages=True, timeout=HEARTBEAT_SECONDS
            )
            if message is None:
                yield ": still running\n\n"
                continue
            state = JobOut.model_validate(json.loads(message["data"]))
            yield f"event: job\ndata: {state.model_dump_json()}\n\n"
    finally:
        await pubsub.unsubscribe()
        await pubsub.aclose()  # type: ignore[no-untyped-call]
