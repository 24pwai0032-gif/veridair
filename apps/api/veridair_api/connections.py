"""Connections to Redis, or to a stand-in inside this process (ADR-011)."""

from __future__ import annotations

from typing import Final

import arq.worker
from arq.connections import ArqRedis, RedisSettings
from redis.asyncio import Redis

IN_MEMORY: Final = "memory://"


async def _nothing(*_: object) -> None:
    return None


def open_redis(url: str) -> tuple[Redis, ArqRedis]:
    """One connection for text (sessions, cache, progress) and one for the job queue."""
    if url != IN_MEMORY:
        return Redis.from_url(url, decode_responses=True), ArqRedis.from_url(url)
    from fakeredis import FakeAsyncRedis, FakeServer  # only installed with the "laptop" extra

    # A worker starts by logging the server's version, a question the stand-in can't answer.
    arq.worker.log_redis_info = _nothing  # type: ignore[attr-defined, assignment, unused-ignore]
    server = FakeServer()
    queue = FakeAsyncRedis(server=server)
    return (
        FakeAsyncRedis(server=server, decode_responses=True),
        ArqRedis(connection_pool=queue.connection_pool),
    )


def queue_settings(url: str) -> RedisSettings:
    """For a worker with its own process, which the stand-in can't have."""
    return RedisSettings() if url == IN_MEMORY else RedisSettings.from_dsn(url)
