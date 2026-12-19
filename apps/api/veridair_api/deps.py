"""Request dependencies. ``Context`` is the only way a route learns which workspace it may touch."""

from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated
from uuid import UUID

from arq.connections import ArqRedis
from fastapi import Depends, Header, HTTPException, Request
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import security
from .db.models import ApiKey, Membership
from .services.storage import LocalStore
from .settings import Settings, get_settings

RANK = {"viewer": 0, "editor": 1, "owner": 2}


async def get_db(request: Request) -> AsyncIterator[AsyncSession]:
    async with request.app.state.sessions() as session:
        yield session


def get_redis(request: Request) -> Redis:
    return request.app.state.redis  # type: ignore[no-any-return]


def get_queue(request: Request) -> ArqRedis:
    return request.app.state.queue  # type: ignore[no-any-return]


def get_store(request: Request) -> LocalStore:
    return request.app.state.store  # type: ignore[no-any-return]


Db = Annotated[AsyncSession, Depends(get_db)]
Queue = Annotated[ArqRedis, Depends(get_queue)]
Store = Annotated[LocalStore, Depends(get_store)]
Cache = Annotated[Redis, Depends(get_redis)]
Config = Annotated[Settings, Depends(get_settings)]


@dataclass(frozen=True)
class Context:
    workspace_id: UUID
    role: str
    user_id: UUID | None  # None when an API key made the call


async def current_user(request: Request, redis: Cache, settings: Config) -> UUID:
    token = request.cookies.get(security.SESSION_COOKIE)
    user_id = await security.session_user(redis, token) if token else None
    if user_id is None:
        raise HTTPException(401, "Sign in to continue")
    if not await security.within_limit(
        redis, f"user:{user_id}", settings.session_requests_per_minute
    ):
        raise HTTPException(429, "Too many requests", {"Retry-After": "60"})
    return user_id


CurrentUser = Annotated[UUID, Depends(current_user)]


async def _from_api_key(key: str, db: AsyncSession, redis: Redis, settings: Settings) -> Context:
    row = await db.scalar(
        select(ApiKey).where(ApiKey.hash == security.digest(key), ApiKey.revoked_at.is_(None))
    )
    if row is None:
        raise HTTPException(401, "This API key is not valid", {"WWW-Authenticate": "Bearer"})
    if not await security.within_limit(
        redis, f"key:{row.id}", settings.api_key_requests_per_minute
    ):
        raise HTTPException(429, "Too many requests for this API key", {"Retry-After": "60"})
    return Context(row.workspace_id, "editor", None)


async def get_context(
    request: Request,
    db: Db,
    redis: Cache,
    settings: Config,
    x_workspace_id: Annotated[UUID | None, Header()] = None,
) -> Context:
    scheme, _, key = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() == "bearer":
        return await _from_api_key(key.strip(), db, redis, settings)

    user_id = await current_user(request, redis, settings)
    query = select(Membership).where(Membership.user_id == user_id)
    if x_workspace_id is not None:
        query = query.where(Membership.workspace_id == x_workspace_id)
    membership = await db.scalar(query.order_by(Membership.workspace_id).limit(1))
    if membership is None:
        raise HTTPException(404, "Workspace not found")
    return Context(membership.workspace_id, membership.role, user_id)


Ctx = Annotated[Context, Depends(get_context)]


def require(role: str) -> Callable[[Context], Awaitable[Context]]:
    async def check(ctx: Ctx) -> Context:
        if RANK[ctx.role] < RANK[role]:
            raise HTTPException(403, f"This needs the {role} role")
        return ctx

    return check


Editor = Annotated[Context, Depends(require("editor"))]
Owner = Annotated[Context, Depends(require("owner"))]
