from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import jobs
from ..db.models import Report
from ..deps import Ctx, Db, Editor, Queue, Store
from ..schemas import JobRef, ReportIn, ReportOut

router = APIRouter(tags=["Reports"])


async def _report(db: AsyncSession, workspace_id: UUID, report_id: UUID) -> Report:
    report = await db.scalar(
        select(Report).where(Report.id == report_id, Report.workspace_id == workspace_id)
    )
    if report is None:
        raise HTTPException(404, "Report not found")
    return report


@router.post("/reports", status_code=202)
async def create_report(body: ReportIn, ctx: Editor, db: Db, queue: Queue) -> JobRef:
    """Make a PDF report for a period"""
    days = (body.period_end - body.period_start).days + 1
    if days < 1:
        raise HTTPException(422, "The first day is after the last day")
    if days > 366:
        raise HTTPException(422, "A report covers at most one year")
    if body.period_start > datetime.now(UTC).date():
        raise HTTPException(422, "This period hasn't started yet")
    job_id = await jobs.enqueue(
        db, queue, ctx.workspace_id, "build_report", workspace_id=ctx.workspace_id, **dict(body)
    )
    return JobRef(job_id=job_id)


@router.get("/reports")
async def list_reports(ctx: Ctx, db: Db) -> list[ReportOut]:
    """Finished reports, newest first"""
    rows = await db.scalars(
        select(Report)
        .where(Report.workspace_id == ctx.workspace_id)
        .order_by(Report.created_at.desc())
        .limit(100)
    )
    return [ReportOut.model_validate(row) for row in rows]


@router.get(
    "/reports/{report_id}/download",
    response_class=FileResponse,
    responses={200: {"content": {"application/pdf": {}}, "description": "The PDF"}},
)
async def download_report(report_id: UUID, ctx: Ctx, db: Db, store: Store) -> FileResponse:
    """Download a report as a PDF"""
    report = await _report(db, ctx.workspace_id, report_id)
    if not store.exists(report.object_key):
        raise HTTPException(404, "The file of this report is gone. Make it again.")
    name = f"veridair-{report.period_start}-{report.period_end}-{report.language}.pdf"
    return FileResponse(
        store.path(report.object_key),
        media_type="application/pdf",
        filename=name,
        content_disposition_type="inline",
        headers={"Cache-Control": "private, no-store"},
    )


@router.delete("/reports/{report_id}", status_code=204)
async def delete_report(report_id: UUID, ctx: Editor, db: Db, store: Store) -> None:
    """Delete a report"""
    report = await _report(db, ctx.workspace_id, report_id)
    key = report.object_key
    await db.delete(report)
    await db.commit()
    store.delete(key)
