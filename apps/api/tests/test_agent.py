"""The agent's routes: who may use them, what they stream, and what they save."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator, Sequence
from typing import Any
from uuid import UUID, uuid4

import asyncpg
import pytest
from fastapi import FastAPI
from httpx import AsyncClient

from veridair_agents.llm import (
    AssistantTurn,
    LLMError,
    Reply,
    ToolCall,
    ToolSpec,
    ToolTurn,
    Turn,
    UserTurn,
)
from veridair_api.settings import get_settings

NewClient = Callable[[], Awaitable[AsyncClient]]
SITE = {"name": "Roof", "lat": 34.0, "lon": 71.5, "timezone": "Asia/Karachi"}


class FakeModel:
    """Calls the tools it was given, then repeats what they said."""

    def __init__(self) -> None:
        self.calls: list[ToolCall] = []
        self.answer: str | None = None
        self.error: Exception | None = None
        self.delay = 0.0
        self.seen: list[Sequence[Turn]] = []
        self.system = ""

    async def stream(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolSpec], may_call: bool
    ) -> AsyncIterator[str | Reply]:
        self.seen.append(list(turns))
        self.system = system
        await asyncio.sleep(self.delay)
        if self.error:
            raise self.error
        last = turns[-1]
        if isinstance(last, UserTurn) and self.calls:
            yield Reply(AssistantTurn("", tuple(self.calls)))
            return
        results = last.results if isinstance(last, ToolTurn) else ()
        text = self.answer or "\n".join(r.content for r in results) or "Hello."
        yield text
        yield Reply(AssistantTurn(text), input_tokens=100, output_tokens=20)


@pytest.fixture
def model(application: FastAPI) -> Iterator[FakeModel]:
    from veridair_api.routers.agent import get_llm

    fake = FakeModel()
    application.dependency_overrides[get_llm] = lambda: fake
    yield fake
    del application.dependency_overrides[get_llm]


async def ask(client: AsyncClient, message: str, **body: Any) -> list[dict[str, Any]]:
    response = await client.post("/agent/chat", json={"message": message, **body})
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/event-stream")
    lines = response.text.splitlines()
    return [json.loads(line[6:]) for line in lines if line.startswith("data: ")]


async def add_sensor(client: AsyncClient, name: str) -> None:
    site = (await client.post("/sites", json=SITE)).json()
    body = {"site_id": site["id"], "name": name, "pollutant": "pm25", "unit": "ug/m3"}
    response = await client.post("/sensors", json=body)
    assert response.status_code == 201, response.text


async def test_a_question_is_answered_streamed_and_saved(
    client: AsyncClient, model: FakeModel, database: str
) -> None:
    await add_sensor(client, "Roof PM-01")
    model.calls = [ToolCall("c1", "list_sensors", {})]
    model.answer = "You have 1 sensor. It costs 250 dollars. It has no calibration."
    events = await ask(client, "How many sensors are there?")
    assert [e["type"] for e in events] == [
        "thread", "tool_start", "tool_end", "text", "withheld", "text", "done",
    ]  # fmt: skip
    shown = "".join(e["text"] for e in events if e["type"] == "text")
    assert shown == "You have 1 sensor. It has no calibration."
    assert events[2]["display"]["rows"] == [["Roof PM-01", "Roof", "", ""]]
    assert "Test Network" in model.system

    thread_id = events[0]["thread"]["id"]
    thread = (await client.get(f"/agent/threads/{thread_id}")).json()
    assert thread["title"] == "How many sensors are there?"
    question, reply = thread["messages"]
    assert (question["role"], question["text"]) == ("user", "How many sensors are there?")
    assert reply["text"] == shown
    assert reply["withheld"] == 1
    assert [s["name"] for s in reply["steps"]] == ["list_sensors"]

    db = await asyncpg.connect(database.replace("+asyncpg", ""))
    row = await db.fetchval("SELECT content FROM agent_messages WHERE id = $1", UUID(reply["id"]))
    await db.close()
    saved = json.loads(row)
    assert saved["usage"] == {"input": 100, "output": 20}
    assert saved["finished"]
    assert saved["first_text_ms"] <= saved["ms"]

    model.calls = []
    model.answer = "You had 1 sensor."
    await ask(client, "And before?", thread_id=thread_id)
    assert [t.text for t in model.seen[-1] if not isinstance(t, ToolTurn)] == [
        "How many sensors are there?", shown, "And before?",
    ]  # fmt: skip

    assert (await client.delete(f"/agent/threads/{thread_id}")).status_code == 204
    assert (await client.get("/agent/threads")).json() == []


async def test_sensors_that_cant_be_checked_are_not_called_healthy(client: AsyncClient) -> None:
    await add_sensor(client, "Roof PM-01")
    events = await ask(client, "Which sensors drifted in the last 30 days?")
    shown = "".join(e["text"] for e in events if e["type"] == "text")
    assert shown == "No sensor has a calibration, so drift can't be checked."


async def test_conversations_are_private(
    client: AsyncClient, new_client: NewClient, anonymous: AsyncClient, model: FakeModel
) -> None:
    thread_id = (await ask(client, "Hello"))[0]["thread"]["id"]
    other = await new_client()
    assert (await other.get(f"/agent/threads/{thread_id}")).status_code == 404
    assert (await other.delete(f"/agent/threads/{thread_id}")).status_code == 404
    body = {"message": "Hi", "thread_id": thread_id}
    assert (await other.post("/agent/chat", json=body)).status_code == 404
    assert (await other.get("/agent/threads")).json() == []
    assert (await anonymous.post("/agent/chat", json=body)).status_code == 401

    key = (await client.post("/api-keys", json={"label": "Logger"})).json()["key"]
    headers = {"Authorization": f"Bearer {key}"}
    response = await anonymous.post("/agent/chat", json={"message": "Hi"}, headers=headers)
    assert response.status_code == 403


async def test_sql_cannot_reach_another_workspace(
    client: AsyncClient, new_client: NewClient, model: FakeModel
) -> None:
    await add_sensor(client, "Secret PM-01")
    other = await new_client()
    await add_sensor(other, "Own PM-02")
    for sql in (
        "SELECT sensor FROM v_sensor_summary",
        "SELECT sensor FROM v_sensor_summary UNION ALL SELECT sensor FROM v_drift_events",
        "SELECT (SELECT max(sensor) FROM v_sensor_summary) AS sensor",
    ):
        model.calls = [ToolCall("c1", "query_readonly", {"sql": sql})]
        (end,) = [e for e in await ask(other, "List them") if e["type"] == "tool_end"]
        assert end["ok"], end
        assert end["display"]["rows"] == [["Own PM-02"]]
    for sql in (
        "SELECT name FROM sensors",
        "SELECT set_config('app.workspace_id', '', false)",
        "DELETE FROM v_sensor_summary",
        "SELECT sensor FROM v_sensor_summary; SELECT 1",
    ):
        model.calls = [ToolCall("c1", "query_readonly", {"sql": sql})]
        (end,) = [e for e in await ask(other, "List them") if e["type"] == "tool_end"]
        assert not end["ok"], sql


async def test_a_broken_model_gives_a_plain_message(client: AsyncClient, model: FakeModel) -> None:
    model.error = LLMError("The language model is busy. Try again in a minute.")
    events = await ask(client, "Hello")
    assert events[-2] == {"type": "error", "message": str(model.error)}
    model.error = RuntimeError("stack trace with secrets")
    events = await ask(client, "Hello")
    assert "secrets" not in events[-2]["message"]
    assert events[-1] == {"type": "done"}


async def test_questions_are_limited(
    client: AsyncClient, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "questions_per_minute", 0)
    response = await client.post("/agent/chat", json={"message": "Hello"})
    assert response.status_code == 429
    assert response.headers["Retry-After"] == "60"


async def test_closing_the_page_stops_the_model_and_keeps_a_record(
    client: AsyncClient, application: FastAPI, model: FakeModel
) -> None:
    from veridair_api.db.models import AgentThread
    from veridair_api.services import chat

    thread_id = (await ask(client, "Hello"))[0]["thread"]["id"]
    async with application.state.sessions() as db:
        thread = await db.get_one(AgentThread, UUID(thread_id))
        turns, name = await chat.start(db, thread, "A long one")
    model.delay = 30
    stream = chat.stream(application.state.sessions, None, model, thread, turns, name, "fake")
    assert '"thread"' in await anext(stream)
    await asyncio.sleep(0.1)
    await stream.aclose()  # type: ignore[attr-defined]
    await asyncio.wait_for(asyncio.gather(*chat._running, return_exceptions=True), 5)
    messages = (await client.get(f"/agent/threads/{thread_id}")).json()["messages"]
    assert [m["role"] for m in messages] == ["user", "assistant"] * 2


async def test_advice_is_public_and_sourced(anonymous: AsyncClient) -> None:
    ask_for = {"category": "unhealthy", "pollutant": "pm25"}
    english = (await anonymous.get("/public/advice", params=ask_for)).json()
    assert "outdoor" in english["lines"][0]
    assert english["sources"][0]["url"].startswith("https://")
    assert not english["unofficial_translation"]
    urdu = (await anonymous.get("/public/advice", params={**ask_for, "language": "ur"})).json()
    assert urdu["unofficial_translation"]
    assert len(urdu["lines"]) == len(english["lines"])
    missing = await anonymous.get("/public/advice", params={**ask_for, "category": uuid4().hex})
    assert missing.status_code == 404
