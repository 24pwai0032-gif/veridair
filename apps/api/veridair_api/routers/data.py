from __future__ import annotations

import hashlib
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool

from .. import jobs
from ..db.models import Dataset, Job
from ..deps import Config, Ctx, Db, Editor, Queue, Store
from ..schemas import AirGradientIn, JobOut, JobRef, NearbyOut, OpenAQIn
from ..services import live
from ..services.sources import PlaceNotFoundError, SourceError

router = APIRouter(tags=["Data"])

CHUNK = 1024 * 1024


@router.post("/datasets", status_code=202)
async def upload_dataset(
    file: UploadFile,
    ctx: Editor,
    db: Db,
    queue: Queue,
    store: Store,
    settings: Config,
    sentinel: Annotated[
        float | None, Form(description="Value that means missing, such as -200")
    ] = None,
) -> JobRef:
    """Upload a CSV of readings"""
    name = (file.filename or "upload.csv")[-200:]
    if not name.lower().endswith(".csv"):
        raise HTTPException(415, "Upload a .csv file")
    key = f"{ctx.workspace_id}/uploads/{uuid4()}.csv"
    path, sha, size = store.new(key), hashlib.sha256(), 0
    try:
        with path.open("wb") as target:
            while chunk := await file.read(CHUNK):
                size += len(chunk)
                if size > settings.max_upload_bytes:
                    limit = settings.max_upload_bytes // 1024**2
                    raise HTTPException(413, f"The file is over {limit} MB")
                sha.update(chunk)
                await run_in_threadpool(target.write, chunk)
    except BaseException:
        store.delete(key)
        raise
    dataset = Dataset(
        workspace_id=ctx.workspace_id,
        filename=name,
        object_key=key,
        sha256=sha.hexdigest(),
        size_bytes=size,
    )
    db.add(dataset)
    await db.flush()
    job_id = await jobs.enqueue(
        db,
        queue,
        ctx.workspace_id,
        "ingest_dataset",
        dataset_id=dataset.id,
        sentinel=sentinel,
    )
    dataset.job_id = job_id
    await db.commit()
    return JobRef(job_id=job_id)


@router.post("/connectors/openaq", status_code=202)
async def connect_openaq(
    body: OpenAQIn, ctx: Editor, db: Db, queue: Queue, settings: Config
) -> JobRef:
    """Link OpenAQ locations. Their history is imported now and refreshed every hour"""
    if not settings.openaq_api_key:
        raise HTTPException(503, "OpenAQ isn't set up on this server. It needs an API key.")
    job_id = await jobs.enqueue(
        db,
        queue,
        ctx.workspace_id,
        "ingest_openaq",
        workspace_id=ctx.workspace_id,
        location_ids=body.location_ids,
        days=body.days,
    )
    return JobRef(job_id=job_id)


@router.get("/connectors/airgradient/nearby")
async def find_live_sensors(
    ctx: Editor,
    db: Db,
    place: Annotated[str, Query(min_length=2, max_length=100)],
    radius_km: Annotated[float, Query(ge=1, le=100)] = 25,
) -> NearbyOut:
    """Find live PM2.5 sensors around a place, on AirGradient's open map"""
    try:
        return await live.find(db, ctx.workspace_id, place, radius_km)
    except SourceError as error:
        code = 404 if isinstance(error, PlaceNotFoundError) else 502
        raise HTTPException(code, str(error)) from error


@router.post("/connectors/airgradient", status_code=202)
async def connect_airgradient(body: AirGradientIn, ctx: Editor, db: Db, queue: Queue) -> JobRef:
    """Add live sensors. Their history is imported now, and new readings every 15 minutes"""
    job_id = await jobs.enqueue(
        db,
        queue,
        ctx.workspace_id,
        "ingest_airgradient",
        workspace_id=ctx.workspace_id,
        location_ids=body.location_ids,
        days=body.days,
        timezone=body.timezone,
    )
    return JobRef(job_id=job_id)


async def _job(db: Db, workspace_id: UUID, job_id: UUID) -> Job:
    row = await db.scalar(select(Job).where(Job.id == job_id, Job.workspace_id == workspace_id))
    if row is None:
        raise HTTPException(404, "Job not found")
    return row


@router.get("/jobs/{job_id}")
async def get_job(job_id: UUID, ctx: Ctx, db: Db) -> JobOut:
    """Get a job's status"""
    return JobOut.model_validate(await _job(db, ctx.workspace_id, job_id))


@router.get(
    "/jobs/{job_id}/events",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/event-stream": {}}, "description": "Job updates"}},
)
async def watch_job(job_id: UUID, request: Request, ctx: Ctx, db: Db) -> StreamingResponse:
    """Stream a job's progress as server-sent events"""
    await _job(db, ctx.workspace_id, job_id)
    await db.close()  # a stream can stay open for minutes, so give the connection back now
    state = request.app.state
    return StreamingResponse(
        jobs.events(state.sessions, state.redis, job_id),
        media_type="text/event-stream",
        # no-transform stops a proxy from compressing the stream, which would hold events back
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )
