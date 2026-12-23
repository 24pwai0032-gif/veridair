from __future__ import annotations

import asyncio
import gc
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress

from fastapi import APIRouter, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.routing import APIRoute
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from . import __version__, errors, jobs
from .connections import IN_MEMORY, open_redis
from .routers import agent, air, auth, data, models, network, reports, workspace
from .schemas import Health, Problem
from .services.storage import LocalStore
from .settings import get_settings


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, pool_size=5, pool_pre_ping=True)
    app.state.sessions = async_sessionmaker(engine, expire_on_commit=False)
    read_only = create_async_engine(settings.database_ro_url) if settings.database_ro_url else None
    app.state.read_only = read_only
    app.state.redis, app.state.queue = open_redis(settings.redis_url)
    app.state.store = LocalStore(settings.object_store_path)
    worker: asyncio.Task[None] | None = None
    if settings.redis_url == IN_MEMORY and settings.environment != "test":
        from .worker import run_here

        await jobs.close_unfinished(app.state.sessions)
        worker = asyncio.create_task(run_here(app.state.queue))
    # Python now and then searches all objects in memory for unused ones, and every answer waits.
    # Leaving out what was loaded at startup, which is never unused, cut that from 111 ms to 4 ms.
    gc.collect()
    gc.freeze()
    try:
        yield
    finally:
        if worker is not None:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)
        await app.state.queue.aclose()
        await app.state.redis.aclose()
        if read_only is not None:
            await read_only.dispose()
        await engine.dispose()


health_router = APIRouter(tags=["System"])


@health_router.get("/health")
async def health(request: Request) -> Health:
    database = cache = False
    with suppress(SQLAlchemyError, OSError):
        async with request.app.state.sessions() as session:
            await session.execute(text("SELECT 1"))
        database = True
    with suppress(RedisError, OSError):
        cache = bool(await request.app.state.redis.ping())
    return Health(
        status="ok" if database and cache else "degraded",
        database=database,
        redis=cache,
        version=__version__,
    )


def _operation_id(route: APIRoute) -> str:
    return route.name


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="Veridair API",
        version=__version__,
        summary="Verified air data, from any sensor.",
        lifespan=lifespan,
        openapi_url="/v1/openapi.json",
        docs_url="/docs",
        redoc_url=None,
        # Operation ids become function names in the generated TypeScript client.
        generate_unique_id_function=_operation_id,
        responses={
            code: {"model": Problem, "content": {"application/problem+json": {}}}
            for code in (401, 403, 404, 422, 429)
        },
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[settings.web_origin],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    errors.install(app)
    for module in (auth, workspace, network, data, models, air, agent, reports):
        app.include_router(module.router, prefix="/v1")
    app.include_router(health_router, prefix="/v1")
    return app


app = create_app()
