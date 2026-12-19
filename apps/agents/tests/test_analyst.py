"""The agent loop and the provider adapters, against scripted models and a fake HTTP server."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass
from typing import Any

import httpx2
import pytest

from veridair_agents.analyst import MAX_CALLS, ToolError, ToolOutput, answer
from veridair_agents.llm import (
    AnthropicClient,
    AssistantTurn,
    LLMError,
    OpenAIClient,
    Reply,
    ToolCall,
    ToolResult,
    ToolSpec,
    ToolTurn,
    Turn,
    UserTurn,
    create_client,
)

SPEC = ToolSpec("count", "Counts sensors", {"type": "object", "properties": {}})


@dataclass
class CountTool:
    spec: ToolSpec = SPEC

    async def run(self, arguments: dict[str, Any]) -> ToolOutput:
        if arguments:
            raise ToolError("No arguments, please")
        return ToolOutput({"sensors": 11}, "Counted the sensors")


class Script:
    """Replies in order, and remembers what it was sent."""

    def __init__(self, *replies: Reply) -> None:
        self.replies = list(replies)
        self.seen: list[tuple[list[Turn], bool]] = []

    async def stream(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolSpec], may_call: bool
    ) -> AsyncIterator[str | Reply]:
        self.seen.append((list(turns), may_call))
        reply = self.replies.pop(0)
        for i in range(0, len(reply.turn.text), 7):
            yield reply.turn.text[i : i + 7]
        yield reply


def call(i: int = 0, **arguments: Any) -> ToolCall:
    return ToolCall(f"c{i}", "count", arguments)


async def run(script: Script, question: str = "How many sensors?") -> list[dict[str, Any]]:
    events = answer(script, {"count": CountTool()}, "system", [UserTurn(question)])
    return [event async for event in events]


def text(events: list[dict[str, Any]]) -> str:
    return "".join(e["text"] for e in events if e["type"] == "text")


async def test_a_tool_result_reaches_the_model_and_the_screen() -> None:
    script = Script(
        Reply(AssistantTurn("", (call(),), native=["blocks"])),
        Reply(AssistantTurn("You have 11 sensors. All is well.")),
    )
    events = await run(script)
    assert [e["type"] for e in events if e["type"] != "usage"] == [
        "tool_start",
        "tool_end",
        "text",
        "text",
    ]
    assert text(events) == "You have 11 sensors. All is well."
    turns = script.seen[1][0]
    assert isinstance(turns[1], AssistantTurn)
    assert turns[1].native == ["blocks"]
    assert turns[2] == ToolTurn((ToolResult("c0", "count", '{"sensors":11}'),))


async def test_a_sentence_with_a_made_up_number_is_withheld() -> None:
    script = Script(
        Reply(AssistantTurn("", (call(),))),
        Reply(AssistantTurn("You have 11 sensors. About 40% are faulty. Check them.")),
    )
    events = await run(script)
    assert text(events) == "You have 11 sensors. Check them."
    assert [e["numbers"] for e in events if e["type"] == "withheld"] == [["40%"]]


async def test_failed_calls_go_back_to_the_model() -> None:
    wrong = ToolCall("c9", "drop_table", {})
    script = Script(
        Reply(AssistantTurn("", (call(0, site="x"), wrong))), Reply(AssistantTurn("Sorry."))
    )
    events = await run(script)
    assert [e["ok"] for e in events if e["type"] == "tool_end"] == [False, False]
    results = script.seen[1][0][2]
    assert isinstance(results, ToolTurn)
    assert all(r.is_error for r in results.results)


async def test_tool_calls_are_limited_but_all_are_answered() -> None:
    many = tuple(call(i) for i in range(MAX_CALLS + 2))
    script = Script(Reply(AssistantTurn("", many)), Reply(AssistantTurn("Done.")))
    events = await run(script)
    assert sum(e["type"] == "tool_end" for e in events) == MAX_CALLS
    results = script.seen[1][0][2]
    assert isinstance(results, ToolTurn)
    assert len(results.results) == len(many)  # a provider rejects unanswered calls
    assert script.seen[1][1] is False  # the last turn may not call tools


async def test_a_refusal_is_explained() -> None:
    events = await run(Script(Reply(AssistantTurn("", ()), stop="refused")))
    assert text(events) == "I can't help with that question."


# --- adapters ---------------------------------------------------------------------------------


def sse(*events: Any) -> httpx2.Response:
    lines = [
        (f"event: {e['type']}\n" if "type" in e else "") + f"data: {json.dumps(e)}\n\n"
        for e in events
    ]
    body = "".join(lines) + ("" if "type" in events[0] else "data: [DONE]\n\n")
    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, text=body)


HISTORY: list[Turn] = [
    UserTurn("How many?"),
    AssistantTurn(
        "", (call(),), native=[{"type": "tool_use", "id": "c0", "name": "count", "input": {}}]
    ),
    ToolTurn((ToolResult("c0", "count", "{}"),)),
]


async def collect(client: Any, may_call: bool = True) -> tuple[str, Reply]:
    pieces = [p async for p in client.stream("Be brief", HISTORY, [SPEC], may_call)]
    assert isinstance(pieces[-1], Reply)
    return "".join(p for p in pieces if isinstance(p, str)), pieces[-1]


async def test_anthropic_adapter() -> None:
    sent: list[dict[str, Any]] = []

    def server(request: httpx2.Request) -> httpx2.Response:
        sent.append(json.loads(request.content))
        usage = {"input_tokens": 30, "output_tokens": 1, "cache_read_input_tokens": 5}
        message = {
            "id": "m", "type": "message", "role": "assistant", "model": "x", "content": [],
            "stop_reason": None, "stop_sequence": None, "usage": usage,
        }  # fmt: skip
        tool = {"type": "tool_use", "id": "t1", "name": "count", "input": {}}
        return sse(
            {"type": "message_start", "message": message},
            {
                "type": "content_block_start",
                "index": 0,
                "content_block": {"type": "text", "text": ""},
            },
            {
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "text_delta", "text": "Let me "},
            },
            {
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "text_delta", "text": "look."},
            },
            {"type": "content_block_stop", "index": 0},
            {"type": "content_block_start", "index": 1, "content_block": tool},
            {
                "type": "content_block_delta",
                "index": 1,
                "delta": {"type": "input_json_delta", "partial_json": '{"site": "Roof"}'},
            },
            {"type": "content_block_stop", "index": 1},
            {
                "type": "message_delta",
                "delta": {"stop_reason": "tool_use", "stop_sequence": None},
                "usage": {"output_tokens": 12},
            },
            {"type": "message_stop"},
        )

    http = httpx2.AsyncClient(transport=httpx2.MockTransport(server))
    words, reply = await collect(AnthropicClient("key", "claude-opus-5-5", http))
    assert words == reply.turn.text == "Let me look."
    assert reply.turn.calls == (ToolCall("t1", "count", {"site": "Roof"}),)
    assert (reply.input_tokens, reply.output_tokens) == (35, 12)
    request = sent[0]
    assert request["system"] == "Be brief"
    assert request["tool_choice"] == {"type": "auto"}
    assert request["messages"][1]["content"][0]["type"] == "tool_use"
    assert request["messages"][2]["content"][0]["tool_use_id"] == "c0"

    await collect(AnthropicClient("key", "claude-opus-5-5", http), may_call=False)
    assert sent[1]["tool_choice"] == {"type": "none"}


async def test_openai_adapter() -> None:
    sent: list[dict[str, Any]] = []

    def chunk(delta: dict[str, Any], finish: str | None = None, **extra: Any) -> dict[str, Any]:
        choice = {"index": 0, "delta": delta, "finish_reason": finish}
        base = {"id": "x", "object": "chat.completion.chunk", "created": 1, "model": "m"}
        return base | {"choices": [choice]} | extra

    def tool(**function: str) -> dict[str, Any]:
        return {"tool_calls": [{"index": 0, "function": function}]}

    def server(request: httpx2.Request) -> httpx2.Response:
        sent.append(json.loads(request.content))
        first = tool(name="count", arguments='{"si')
        first["tool_calls"][0] |= {"id": "t1", "type": "function"}
        usage = {"prompt_tokens": 9, "completion_tokens": 4, "total_tokens": 13}
        return sse(
            chunk({"role": "assistant", "content": "Look"}),
            chunk({"content": "ing."}),
            chunk(first),
            chunk(tool(arguments='te": "Roof"}')),
            chunk({}, "tool_calls"),
            chunk({}) | {"choices": [], "usage": usage},
        )

    http = httpx2.AsyncClient(transport=httpx2.MockTransport(server))
    words, reply = await collect(OpenAIClient("key", "some-model", http_client=http))
    assert words == "Looking."
    assert reply.turn.calls == (ToolCall("t1", "count", {"site": "Roof"}),)
    assert (reply.input_tokens, reply.output_tokens) == (9, 4)
    roles = [m["role"] for m in sent[0]["messages"]]
    assert roles == ["system", "user", "assistant", "tool"]


@pytest.mark.parametrize("adapter", [AnthropicClient, OpenAIClient])
async def test_a_provider_failure_hides_its_details(adapter: Any) -> None:
    def server(request: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(400, json={"error": {"message": "secret detail"}})

    http = httpx2.AsyncClient(transport=httpx2.MockTransport(server))
    with pytest.raises(LLMError) as caught:
        await collect(adapter("key", "m", http_client=http))
    assert "secret" not in str(caught.value)


def test_missing_settings_are_named() -> None:
    with pytest.raises(LLMError, match="LLM_API_KEY"):
        create_client("anthropic", "", "")
    with pytest.raises(LLMError, match="LLM_MODEL"):
        create_client("groq", "", "key")
