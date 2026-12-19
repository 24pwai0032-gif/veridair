"""The monthly report: gather the figures, word them, and print them as a PDF."""

from __future__ import annotations

import asyncio
from datetime import date
from uuid import UUID, uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from veridair_agents.llm import LLMClient

from ..db.models import Report
from ..schemas import Language
from ..services.storage import LocalStore
from .facts import gather
from .render import to_html, to_pdf
from .summary import write_summary


async def build(
    db: AsyncSession,
    store: LocalStore,
    workspace_id: UUID,
    start: date,
    end: date,
    language: Language,
    llm: LLMClient | None = None,
) -> Report:
    """Save a report for these days. Without a language model the summary has fixed wording."""
    facts = await gather(db, workspace_id, start, end)
    written = await write_summary(llm, facts, language) if llm else None
    pdf = await asyncio.to_thread(lambda: to_pdf(to_html(facts, language, written=written)))
    key = f"{workspace_id}/reports/{uuid4()}.pdf"
    await asyncio.to_thread(store.new(key).write_bytes, pdf)
    report = Report(
        workspace_id=workspace_id,
        period_start=start,
        period_end=end,
        language=language,
        object_key=key,
    )
    db.add(report)
    await db.commit()
    return report
