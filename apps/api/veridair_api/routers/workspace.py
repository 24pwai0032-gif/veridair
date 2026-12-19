from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, HTTPException
from sqlalchemy import select, update

from .. import security
from ..db.models import ApiKey, Workspace
from ..deps import Db, Owner
from ..schemas import ApiKeyCreated, ApiKeyIn, ApiKeyOut, WorkspaceIn, WorkspaceOut

router = APIRouter(tags=["Workspace"])


@router.patch("/workspace")
async def update_workspace(body: WorkspaceIn, ctx: Owner, db: Db) -> WorkspaceOut:
    """Rename the workspace, or turn its public status page on or off"""
    row = await db.get_one(Workspace, ctx.workspace_id)
    for field, value in body.model_dump(exclude_none=True).items():
        setattr(row, field, value)
    await db.commit()
    return WorkspaceOut(
        id=row.id,
        name=row.name,
        slug=row.slug,
        role=ctx.role,  # type: ignore[arg-type]
        public_status=row.public_status,
        data_notice=row.data_notice,
    )


@router.get("/api-keys")
async def list_api_keys(ctx: Owner, db: Db) -> list[ApiKeyOut]:
    """List active API keys"""
    rows = await db.scalars(
        select(ApiKey)
        .where(ApiKey.workspace_id == ctx.workspace_id, ApiKey.revoked_at.is_(None))
        .order_by(ApiKey.created_at)
    )
    return [ApiKeyOut.model_validate(row) for row in rows]


@router.post("/api-keys", status_code=201)
async def create_api_key(body: ApiKeyIn, ctx: Owner, db: Db) -> ApiKeyCreated:
    """Create an API key. The key is shown once"""
    key, hashed = security.new_api_key()
    row = ApiKey(workspace_id=ctx.workspace_id, hash=hashed, label=body.label)
    db.add(row)
    await db.commit()
    return ApiKeyCreated(id=row.id, label=row.label, created_at=row.created_at, key=key)


@router.delete("/api-keys/{key_id}", status_code=204)
async def revoke_api_key(key_id: UUID, ctx: Owner, db: Db) -> None:
    """Revoke an API key"""
    revoked = await db.scalar(
        update(ApiKey)
        .where(
            ApiKey.id == key_id,
            ApiKey.workspace_id == ctx.workspace_id,
            ApiKey.revoked_at.is_(None),
        )
        .values(revoked_at=datetime.now(UTC))
        .returning(ApiKey.id)
    )
    if revoked is None:
        raise HTTPException(404, "API key not found")
    await db.commit()
