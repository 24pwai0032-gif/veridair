"""One question to the analyst: run it, stream it, and write down what happened."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from contextlib import suppress
from datetime import UTC, datetime
from typing import Any, Final
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from veridair_agents import analyst
from veridair_agents.llm import AssistantTurn, LLMClient, LLMError, Turn, UserTurn

from ..db.models import AgentMessage, AgentThread, Workspace
from ..schemas import ChatEvent, MessageOut, ThreadOut
from .analyst_tools import AnalystTools

log = logging.getLogger("veridair.agent")

HISTORY: Final = 12  # earlier messages the model sees
HEARTBEAT_SECONDS: Final = 10
TIMEOUT_SECONDS: Final = 180

_running: set[asyncio.Task[None]] = set()  # the event loop itself keeps only weak references


def to_message(row: AgentMessage) -> MessageOut:
    content = row.content
    return MessageOut(
        id=row.id,
        role=row.role,  # type: ignore[arg-type]
        text=content["text"],
        steps=content.get("steps", []),
        withheld=len(content.get("withheld", [])),
        created_at=row.created_at,
    )


async def messages(db: AsyncSession, thread_id: UUID) -> list[AgentMessage]:
    query = select(AgentMessage).where(AgentMessage.thread_id == thread_id)
    return list(await db.scalars(query.order_by(AgentMessage.created_at)))


async def start(db: AsyncSession, thread: AgentThread, question: str) -> tuple[list[Turn], str]:
    """Save the question. Returns the conversation so far and the workspace's name."""
    earlier = await messages(db, thread.id)
    turns: list[Turn] = [
        UserTurn(m.content["text"]) if m.role == "user" else AssistantTurn(m.content["text"])
        for m in earlier[-HISTORY:]
        if m.content["text"].strip()
    ]
    # The first message a model sees has to be a question.
    while turns and not isinstance(turns[0], UserTurn):
        turns.pop(0)
    db.add(AgentMessage(thread_id=thread.id, role="user", content={"text": question}))
    workspace = await db.get_one(Workspace, thread.workspace_id)
    await db.commit()
    return [*turns, UserTurn(question)], workspace.name


async def stream(
    sessions: async_sessionmaker[AsyncSession],
    read_only: AsyncEngine | None,
    llm: LLMClient,
    thread: AgentThread,
    turns: list[Turn],
    workspace: str,
    model: str,
) -> AsyncIterator[str]:
    """Server-sent events. Closing the stream stops the model."""
    queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
    queue.put_nowait({"type": "thread", "thread": ThreadOut.model_validate(thread)})
    system = analyst.PROMPT.format(workspace=workspace, today=datetime.now(UTC).date())
    record: dict[str, Any] = {"text": "", "steps": [], "withheld": [], "model": model}

    async def work() -> None:
        usage = {"input": 0, "output": 0}
        started, arguments = time.perf_counter(), {}

        def elapsed() -> int:
            return round((time.perf_counter() - started) * 1000)

        try:
            async with asyncio.timeout(TIMEOUT_SECONDS), sessions() as db:
                tools = AnalystTools(db, read_only, thread.workspace_id).all()
                async for event in analyst.answer(llm, tools, system, turns):
                    record.setdefault("first_event_ms", elapsed())
                    kind = event["type"]
                    if kind == "usage":
                        usage = {k: v + event[k] for k, v in usage.items()}
                        continue
                    if kind == "text":
                        record.setdefault("first_text_ms", elapsed())
                        record["text"] += event["text"]
                    elif kind == "withheld":
                        record["withheld"].append(event["numbers"])
                    elif kind == "tool_start":
                        arguments[event["id"]] = event["arguments"]
                    elif kind == "tool_end":
                        event = event | {"arguments": arguments[event["id"]]}
                        record["steps"].append({k: v for k, v in event.items() if k != "type"})
                    queue.put_nowait(event)
            record["finished"] = True
        except LLMError as error:
            record["error"] = str(error)
        except TimeoutError:
            record["error"] = "That took too long. Try a narrower question."
        except Exception:
            log.exception("The analyst failed in thread %s", thread.id)
            record["error"] = "Something went wrong on our side. The error has been logged."
        finally:
            # Also reached when the person closes the page, so every run is logged.
            record.update(ms=elapsed(), usage=usage)
            try:
                async with sessions() as db:
                    db.add(AgentMessage(thread_id=thread.id, role="assistant", content=record))
                    await db.commit()
            except SQLAlchemyError:
                log.warning("Couldn't save an answer in thread %s; was it deleted?", thread.id)
            if "error" in record:
                queue.put_nowait({"type": "error", "message": record["error"]})
            queue.put_nowait({"type": "done"})
            queue.put_nowait(None)

    task = asyncio.create_task(work())
    _running.add(task)
    task.add_done_callback(_running.discard)
    try:
        while True:
            event = None
            with suppress(TimeoutError):
                event = await asyncio.wait_for(queue.get(), HEARTBEAT_SECONDS)
                if event is None:
                    return
            if event is None:
                yield ": still thinking\n\n"  # proxies close a stream that stays silent
            else:
                yield f"data: {ChatEvent.model_validate(event).model_dump_json()}\n\n"
    finally:
        task.cancel()
