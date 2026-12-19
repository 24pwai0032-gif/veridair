"""One small interface over the LLM providers, so the agent depends on none of them (ADR-005)."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass, field
from typing import Any, Final, Literal, Protocol

GROQ_URL: Final = "https://api.groq.com/openai/v1"
MAX_OUTPUT: Final = 16_000


class LLMError(Exception):
    """The provider failed. The message is safe to show."""


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    parameters: dict[str, Any]


@dataclass(frozen=True)
class ToolCall:
    id: str
    name: str
    arguments: dict[str, Any]


@dataclass(frozen=True)
class ToolResult:
    call_id: str
    name: str
    content: str
    is_error: bool = False


@dataclass(frozen=True)
class UserTurn:
    text: str


@dataclass(frozen=True)
class AssistantTurn:
    text: str
    calls: tuple[ToolCall, ...] = ()
    # The provider's own content blocks, sent back unchanged while the agent is still working.
    native: Any = field(default=None, compare=False, repr=False)


@dataclass(frozen=True)
class ToolTurn:
    results: tuple[ToolResult, ...]


Turn = UserTurn | AssistantTurn | ToolTurn


@dataclass(frozen=True)
class Reply:
    """Ends every stream."""

    turn: AssistantTurn
    stop: Literal["done", "length", "refused"] = "done"
    input_tokens: int = 0
    output_tokens: int = 0


class LLMClient(Protocol):
    def stream(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolSpec], may_call: bool
    ) -> AsyncIterator[str | Reply]:
        """Text as it is written, then one ``Reply``."""
        ...


def create_client(provider: str, model: str, api_key: str) -> LLMClient:
    if provider == "fake":
        from .scripted import ScriptedClient

        scripted: LLMClient = ScriptedClient()
        return scripted
    if not api_key:
        raise LLMError(f"Set LLM_API_KEY to use {provider}")
    if provider == "anthropic":
        return AnthropicClient(api_key, model or "claude-opus-5-5")
    if not model:
        raise LLMError(f"Set LLM_MODEL to use {provider}")
    return OpenAIClient(api_key, model, GROQ_URL if provider == "groq" else None)


class AnthropicClient:
    def __init__(self, api_key: str, model: str, http_client: Any = None) -> None:
        import anthropic

        self._errors = anthropic.APIError
        self._client = anthropic.AsyncAnthropic(
            api_key=api_key, timeout=120, http_client=http_client
        )
        self._model = model

    @staticmethod
    def _message(turn: Turn) -> dict[str, Any]:
        if isinstance(turn, UserTurn):
            return {"role": "user", "content": turn.text}
        if isinstance(turn, AssistantTurn):
            return {"role": "assistant", "content": turn.native or turn.text}
        blocks = [
            {
                "type": "tool_result",
                "tool_use_id": r.call_id,
                "content": r.content,
                "is_error": r.is_error,
            }
            for r in turn.results
        ]
        return {"role": "user", "content": blocks}

    async def stream(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolSpec], may_call: bool
    ) -> AsyncIterator[str | Reply]:
        request: dict[str, Any] = {
            "model": self._model,
            "max_tokens": MAX_OUTPUT,
            "system": system,
            "messages": [self._message(t) for t in turns],
            "cache_control": {"type": "ephemeral"},
            # Short, factual answers over tools. Low effort keeps the first words quick.
            "output_config": {"effort": "low"},
        }
        if tools:
            request["tools"] = [
                {"name": t.name, "description": t.description, "input_schema": t.parameters}
                for t in tools
            ]
            request["tool_choice"] = {"type": "auto" if may_call else "none"}
        try:
            async with self._client.messages.stream(**request) as stream:
                async for event in stream:
                    if event.type == "text":
                        yield event.text
                final = await stream.get_final_message()
        except self._errors as error:
            raise LLMError("The language model didn't answer. Try again in a minute.") from error
        refused = final.stop_reason == "refusal"
        cut_off = final.stop_reason == "max_tokens"
        calls = tuple(
            ToolCall(b.id, b.name, dict(b.input)) for b in final.content if b.type == "tool_use"
        )
        usage = final.usage
        yield Reply(
            AssistantTurn(
                "".join(b.text for b in final.content if b.type == "text"),
                () if refused or cut_off else calls,  # a cut-off call may be missing arguments
                final.content,
            ),
            "refused" if refused else "length" if cut_off else "done",
            usage.input_tokens
            + (usage.cache_read_input_tokens or 0)
            + (usage.cache_creation_input_tokens or 0),
            usage.output_tokens,
        )


class OpenAIClient:
    """OpenAI, and any service with the same chat API, such as Groq."""

    def __init__(
        self, api_key: str, model: str, base_url: str | None = None, http_client: Any = None
    ) -> None:
        import openai

        self._errors = openai.OpenAIError
        self._client = openai.AsyncOpenAI(
            api_key=api_key, base_url=base_url, timeout=120, http_client=http_client
        )
        self._model = model

    @staticmethod
    def _messages(turn: Turn) -> list[dict[str, Any]]:
        if isinstance(turn, UserTurn):
            return [{"role": "user", "content": turn.text}]
        if isinstance(turn, ToolTurn):
            return [
                {"role": "tool", "tool_call_id": r.call_id, "content": r.content}
                for r in turn.results
            ]
        message: dict[str, Any] = {"role": "assistant", "content": turn.text or None}
        if turn.calls:
            message["tool_calls"] = [
                {
                    "id": c.id,
                    "type": "function",
                    "function": {"name": c.name, "arguments": json.dumps(c.arguments)},
                }
                for c in turn.calls
            ]
        return [message]

    async def stream(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolSpec], may_call: bool
    ) -> AsyncIterator[str | Reply]:
        request: dict[str, Any] = {
            "model": self._model,
            "messages": [{"role": "system", "content": system}]
            + [m for t in turns for m in self._messages(t)],
            "stream": True,
            "stream_options": {"include_usage": True},
        }
        if tools:
            request["tools"] = [
                {
                    "type": "function",
                    "function": {
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.parameters,
                    },
                }
                for t in tools
            ]
            request["tool_choice"] = "auto" if may_call else "none"
        text, finish, sent, received = "", "stop", 0, 0
        parts: dict[int, dict[str, str]] = {}
        try:
            async for chunk in await self._client.chat.completions.create(**request):
                if chunk.usage:
                    sent, received = chunk.usage.prompt_tokens, chunk.usage.completion_tokens
                for choice in chunk.choices:
                    finish = choice.finish_reason or finish
                    if choice.delta.content:
                        text += choice.delta.content
                        yield choice.delta.content
                    for delta in choice.delta.tool_calls or []:
                        part = parts.setdefault(delta.index, {"id": "", "name": "", "args": ""})
                        part["id"] = delta.id or part["id"]
                        if delta.function:
                            part["name"] += delta.function.name or ""
                            part["args"] += delta.function.arguments or ""
        except self._errors as error:
            raise LLMError("The language model didn't answer. Try again in a minute.") from error
        calls = tuple(
            ToolCall(p["id"], p["name"], _arguments(p["args"])) for _, p in sorted(parts.items())
        )
        cut_off, refused = finish == "length", finish == "content_filter"
        yield Reply(
            AssistantTurn(text, () if cut_off or refused else calls),
            "refused" if refused else "length" if cut_off else "done",
            sent,
            received,
        )


def _arguments(text: str) -> dict[str, Any]:
    """Broken JSON becomes an argument no tool accepts, so the model is told and can retry."""
    try:
        value = json.loads(text or "{}")
    except ValueError:
        value = None
    return value if isinstance(value, dict) else {"invalid_json": text[:500]}
