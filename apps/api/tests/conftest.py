"""Integration fixtures. They need the Postgres and Redis from docker compose or CI.

A plain Postgres will do, and REDIS_URL=memory:// replaces Redis. Without a database the tests skip,
unless VERIDAIR_REQUIRE_DB is set, as it is in CI.
"""

from __future__ import annotations

import os
import subprocess
import sys
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from uuid import uuid4

import asyncpg
import pytest
from asgi_lifespan import LifespanManager
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from redis.asyncio import Redis

API_DIR = Path(__file__).resolve().parents[1]
BASE_URL = os.environ.get(
    "DATABASE_URL", "postgresql+asyncpg://veridair:veridair@localhost:5433/veridair"
)
TEST_URL = BASE_URL.rsplit("/", 1)[0] + "/veridair_test"
os.environ["DATABASE_URL"] = TEST_URL
os.environ["ENVIRONMENT"] = "test"
os.environ["QUESTIONS_PER_MINUTE"] = "100"
os.environ.setdefault(
    "DATABASE_RO_URL",
    TEST_URL.replace("//veridair:veridair@", "//veridair_ro:veridair_ro@"),
)
os.environ.setdefault("REDIS_URL", "redis://localhost:6380/15")

IN_MEMORY = os.environ["REDIS_URL"] == "memory://"

NewClient = Callable[[], Awaitable[AsyncClient]]


@pytest.fixture(scope="session")
async def database() -> str:
    try:
        admin = await asyncpg.connect(BASE_URL.replace("+asyncpg", ""), timeout=3)
    except (OSError, asyncpg.PostgresError, TimeoutError) as error:
        if os.environ.get("VERIDAIR_REQUIRE_DB"):
            raise
        pytest.skip(f"No database: {error}")
    await admin.execute("DROP DATABASE IF EXISTS veridair_test WITH (FORCE)")
    await admin.execute("CREATE DATABASE veridair_test")
    await admin.close()
    for command in (["-m", "alembic", "upgrade", "head"], ["-m", "veridair_api.bootstrap"]):
        subprocess.run([sys.executable, *command], cwd=API_DIR, check=True, timeout=120)
    return TEST_URL


@pytest.fixture(scope="session")
def application(database: str) -> FastAPI:
    from veridair_api.main import create_app

    return create_app()


@pytest.fixture(scope="session")
async def app(application: FastAPI) -> AsyncIterator[FastAPI]:
    """The running app. Use ``application`` to replace one of its dependencies."""
    if not IN_MEMORY:
        redis = Redis.from_url(os.environ["REDIS_URL"])
        await redis.flushdb()
        await redis.aclose()
    async with LifespanManager(application, startup_timeout=30):
        yield application


@pytest.fixture
async def new_client(app: object) -> AsyncIterator[NewClient]:
    """Make signed-in clients. Each call registers a new user with their own workspace."""
    opened: list[AsyncClient] = []

    async def make() -> AsyncClient:
        client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test/v1")  # type: ignore[arg-type]
        opened.append(client)
        body = {
            "email": f"{uuid4().hex}@example.com",
            "name": "Test User",
            "password": "a long enough password",
            "workspace_name": "Test Network",
        }
        response = await client.post("/auth/register", json=body)
        assert response.status_code == 201, response.text
        client.headers["x-test-email"] = body["email"]
        return client

    yield make
    for client in opened:
        await client.aclose()


@pytest.fixture
async def client(new_client: NewClient) -> AsyncClient:
    return await new_client()


@pytest.fixture
async def anonymous(app: object) -> AsyncIterator[AsyncClient]:
    transport = ASGITransport(app=app)  # type: ignore[arg-type]
    async with AsyncClient(transport=transport, base_url="http://test/v1") as client:
        yield client


@pytest.fixture
def printer() -> None:
    """For tests that make a PDF: skip where nothing can print one."""
    from veridair_api.report.render import find_browser

    if find_browser() is None:
        pytest.importorskip("weasyprint", exc_type=OSError)


@pytest.fixture
def run_jobs(app: FastAPI) -> Callable[[], Awaitable[None]]:
    """Run every queued job with the real worker, then stop."""
    from veridair_api.worker import run_here

    async def run() -> None:
        await run_here(app.state.queue, burst=True, cron_jobs=None, poll_delay=0.05)

    return run
