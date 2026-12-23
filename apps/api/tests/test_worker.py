"""Scheduled jobs, on the real scheduler."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from arq import cron
from arq.worker import Retry
from fastapi import FastAPI

from veridair_api.services import readings
from veridair_api.worker import run_here, spaced


async def test_a_computer_that_wakes_up_catches_up_once(app: FastAPI) -> None:
    ran = []

    async def look(ctx: dict[str, Any]) -> None:
        ran.append(datetime.now(UTC))

    missed = cron(spaced(look, 12), minute={2, 17, 32, 47})
    missed.next_run = datetime.now(UTC) - timedelta(hours=7)
    await run_here(app.state.queue, burst=True, cron_jobs=[missed], poll_delay=0.01)
    assert missed.next_run > datetime.now(UTC)  # all 28 runs were started
    assert len(ran) == 1


async def test_a_run_without_an_answer_does_not_count(app: FastAPI) -> None:
    answers = iter([False, True])

    async def ask(ctx: dict[str, Any]) -> bool:
        return next(answers)

    job, ctx = spaced(ask, 12), {"redis": app.state.queue}
    with pytest.raises(Retry):
        await job(ctx)
    await job(ctx)
    await job(ctx)  # a third question would fail


async def test_jobs_that_write_the_same_network_take_turns(app: FastAPI) -> None:
    network, other = uuid4(), uuid4()
    async with app.state.sessions() as first, app.state.sessions() as second:
        await readings.take_turn(first, network)
        await asyncio.wait_for(readings.take_turn(second, other), 5)
        waiting = asyncio.create_task(readings.take_turn(second, network))
        done, _ = await asyncio.wait([waiting], timeout=0.3)
        assert not done
        await first.commit()
        await asyncio.wait_for(waiting, 5)
