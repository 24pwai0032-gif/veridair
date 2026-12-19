from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from veridair_agents import advice
from veridair_agents.llm import LLMClient, LLMError, create_client

from .. import security
from ..db.models import AgentThread
from ..deps import Cache, Config, Context, Ctx, Db
from ..schemas import (
    AdviceOut,
    ChatEvent,
    ChatIn,
    Language,
    Persona,
    Pollutant,
    SourceLink,
    ThreadDetail,
    ThreadOut,
)
from ..services import chat

router = APIRouter(tags=["Agent"])

_client = lru_cache(maxsize=4)(create_client)


def get_llm(settings: Config) -> LLMClient:
    try:
        return _client(settings.llm_provider, settings.llm_model, settings.llm_api_key)
    except LLMError as error:
        raise HTTPException(503, f"The assistant isn't set up: {error}") from error


Llm = Annotated[LLMClient, Depends(get_llm)]


def _person(ctx: Context) -> UUID:
    if ctx.user_id is None:
        raise HTTPException(403, "Conversations belong to a person, so sign in to use the agent")
    return ctx.user_id


async def _thread(db: AsyncSession, ctx: Context, thread_id: UUID) -> AgentThread:
    thread = await db.scalar(
        select(AgentThread).where(
            AgentThread.id == thread_id,
            AgentThread.workspace_id == ctx.workspace_id,
            AgentThread.user_id == _person(ctx),
        )
    )
    if thread is None:
        raise HTTPException(404, "Conversation not found")
    return thread


@router.post(
    "/agent/chat",
    response_class=StreamingResponse,
    responses={
        200: {"model": ChatEvent, "content": {"text/event-stream": {}}},
        503: {"description": "No language model is set up"},
    },
)
async def ask_agent(
    body: ChatIn, request: Request, ctx: Ctx, db: Db, redis: Cache, settings: Config, llm: Llm
) -> StreamingResponse:
    """Ask a question about the network. The answer arrives as server-sent events"""
    user_id = _person(ctx)
    question = body.message.strip()
    if not question:
        raise HTTPException(422, "Type a question")
    if not await security.within_limit(redis, f"ask:{user_id}", settings.questions_per_minute):
        raise HTTPException(429, "Wait a minute before asking more", {"Retry-After": "60"})
    if body.thread_id is not None:
        thread = await _thread(db, ctx, body.thread_id)
    else:
        title = question if len(question) <= 80 else question[:79].rstrip() + "…"
        thread = AgentThread(workspace_id=ctx.workspace_id, user_id=user_id, title=title)
        db.add(thread)
        await db.flush()
    turns, workspace = await chat.start(db, thread, question)
    await db.close()  # an answer can take a minute, so give the connection back now
    state = request.app.state
    model = f"{settings.llm_provider}:{settings.llm_model or 'default'}"
    return StreamingResponse(
        chat.stream(state.sessions, state.read_only, llm, thread, turns, workspace, model),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.get("/agent/threads")
async def get_threads(ctx: Ctx, db: Db) -> list[ThreadOut]:
    """Your conversations in this workspace, newest first"""
    rows = await db.scalars(
        select(AgentThread)
        .where(AgentThread.workspace_id == ctx.workspace_id, AgentThread.user_id == _person(ctx))
        .order_by(AgentThread.created_at.desc())
        .limit(50)
    )
    return [ThreadOut.model_validate(row) for row in rows]


@router.get("/agent/threads/{thread_id}")
async def get_thread(thread_id: UUID, ctx: Ctx, db: Db) -> ThreadDetail:
    """One conversation with its messages"""
    thread = await _thread(db, ctx, thread_id)
    rows = await chat.messages(db, thread.id)
    return ThreadDetail(
        id=thread.id,
        title=thread.title,
        created_at=thread.created_at,
        messages=[chat.to_message(row) for row in rows],
    )


@router.delete("/agent/threads/{thread_id}", status_code=204)
async def delete_thread(thread_id: UUID, ctx: Ctx, db: Db) -> None:
    """Delete a conversation"""
    await db.delete(await _thread(db, ctx, thread_id))
    await db.commit()


@router.get("/public/advice", tags=["Public"])
async def get_advice(
    request: Request,
    redis: Cache,
    settings: Config,
    category: str,
    pollutant: Pollutant,
    persona: Persona = "general",
    language: Language = "en",
) -> AdviceOut:
    """Official advice for a category of air quality. No sign-in needed"""
    address = request.client.host if request.client else "unknown"
    if not await security.within_limit(
        redis, f"advice:{address}", settings.public_requests_per_minute
    ):
        raise HTTPException(429, "Too many requests", {"Retry-After": "60"})
    try:
        found = advice.advise(category, pollutant, persona, language)
    except KeyError as error:
        raise HTTPException(404, f"There is no advice for {pollutant} at '{category}'") from error
    return AdviceOut(
        lines=found.lines,
        sources=[SourceLink(title=s.title, url=s.url) for s in found.sources],
        unofficial_translation=found.unofficial_translation,
    )
