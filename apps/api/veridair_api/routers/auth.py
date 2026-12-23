from __future__ import annotations

import re
import secrets
import unicodedata

from fastapi import APIRouter, HTTPException, Request, Response
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from .. import security
from ..db.models import Membership, User, Workspace
from ..deps import Cache, Config, CurrentUser, Db
from ..schemas import LoginIn, MeOut, RegisterIn, WorkspaceOut
from ..settings import Settings

router = APIRouter(tags=["Accounts"])


def slugify(name: str) -> str:
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    base = re.sub(r"[^a-z0-9]+", "-", ascii_name).strip("-")[:40].strip("-") or "workspace"
    return f"{base}-{secrets.token_hex(3)}"


async def _me(db: AsyncSession, user: User) -> MeOut:
    rows = await db.execute(
        select(Workspace, Membership.role)
        .join(Membership, Membership.workspace_id == Workspace.id)
        .where(Membership.user_id == user.id)
        .order_by(Workspace.created_at, Workspace.id)
    )
    workspaces = [
        WorkspaceOut(
            id=w.id,
            name=w.name,
            slug=w.slug,
            role=role,
            public_status=w.public_status,
            data_notice=w.data_notice,
        )
        for w, role in rows
    ]
    return MeOut(id=user.id, email=user.email, name=user.name, workspaces=workspaces)


def _set_cookie(response: Response, token: str, settings: Settings) -> None:
    response.set_cookie(
        security.SESSION_COOKIE,
        token,
        max_age=settings.session_days * 86_400,
        httponly=True,
        samesite="lax",
        secure=settings.secure_cookies,
    )


@router.post("/auth/register", status_code=201)
async def register(
    body: RegisterIn, response: Response, db: Db, redis: Cache, settings: Config
) -> MeOut:
    password_hash = await run_in_threadpool(security.hash_password, body.password)
    user = User(email=body.email, name=body.name, password_hash=password_hash)
    workspace = Workspace(name=body.workspace_name, slug=slugify(body.workspace_name))
    db.add_all([user, workspace])
    try:
        await db.flush()
    except IntegrityError as error:
        raise HTTPException(409, "An account with this email already exists") from error
    db.add(Membership(user_id=user.id, workspace_id=workspace.id, role="owner"))
    await db.commit()
    _set_cookie(
        response, await security.create_session(redis, user.id, settings.session_days), settings
    )
    return await _me(db, user)


@router.post("/auth/login")
async def login(
    body: LoginIn, request: Request, response: Response, db: Db, redis: Cache, settings: Config
) -> MeOut:
    client = request.client.host if request.client else "unknown"
    attempts = f"login:{client}:{body.email.lower()}"
    if not await security.within_limit(redis, attempts, settings.login_attempts_per_minute):
        raise HTTPException(429, "Too many attempts. Wait a minute.", {"Retry-After": "60"})
    user = await db.scalar(select(User).where(User.email == body.email))
    stored = user.password_hash if user else None
    if not await run_in_threadpool(security.verify_password, body.password, stored) or not user:
        raise HTTPException(401, "The email or password is wrong")
    _set_cookie(
        response, await security.create_session(redis, user.id, settings.session_days), settings
    )
    return await _me(db, user)


@router.post("/auth/logout", status_code=204)
async def logout(request: Request, response: Response, redis: Cache) -> None:
    if token := request.cookies.get(security.SESSION_COOKIE):
        await security.end_session(redis, token)
    response.delete_cookie(security.SESSION_COOKIE)


@router.get("/me")
async def me(user_id: CurrentUser, db: Db) -> MeOut:
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(401, "Sign in to continue")
    return await _me(db, user)
