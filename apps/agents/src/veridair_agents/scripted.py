"""A stand-in for a language model: fixed rules pick the tools and word the answer.

It needs no key and costs nothing, so tests, CI and the demo use it. It understands only common
questions about a network, in English. It is not evidence of how well a real model would do.
"""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator, Callable, Sequence
from typing import Any

from .llm import AssistantTurn, Reply, ToolCall, ToolSpec, ToolTurn, Turn, UserTurn

_HELP = (
    "I'm the built-in helper, not a language model, so I only understand common questions. "
    "Ask which sensors drifted, how accurate a calibration is, how many days were over the limit, "
    "or what a sensor measured."
)
_UNITS = {"ug/m3": "µg/m³", "mg/m3": "mg/m³"}
_NAMES = {"pm25": "PM2.5", "no2": "NO₂", "co": "CO"}


class ScriptedClient:
    async def stream(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolSpec], may_call: bool
    ) -> AsyncIterator[str | Reply]:
        asked = max(i for i, turn in enumerate(turns) if isinstance(turn, UserTurn))
        question = turns[asked]
        assert isinstance(question, UserTurn)
        done = [r for t in turns[asked:] if isinstance(t, ToolTurn) for r in t.results]
        calls = _plan(question.text, [r.name for r in done], _known_sensors(turns))
        if calls and may_call:
            numbered = [ToolCall(f"call_{len(done) + i}", n, a) for i, (n, a) in enumerate(calls)]
            yield Reply(AssistantTurn("", tuple(numbered)))
            return
        parts = [
            result.content if result.is_error else _WORDING[result.name](json.loads(result.content))
            for result in done
            if result.is_error or result.name in _WORDING
        ]
        looked_up = bool(done) and done[0].name == "list_sensors" and not done[0].is_error
        if looked_up and len(done) > 1:
            parts = parts[1:]  # it was only used to find names
        elif looked_up and _needs_a_name(question.text):
            parts = ["I couldn't find a sensor with that name. Use its name as the list shows it."]
        answer = "\n\n".join(parts) or _HELP
        for word in re.findall(r"\S+\s*", answer):
            yield word
        yield Reply(AssistantTurn(answer))


def _known_sensors(turns: Sequence[Turn]) -> list[str] | None:
    """Sensor names from the last listing, or None when nothing was listed."""
    for turn in reversed(turns):
        for result in turn.results if isinstance(turn, ToolTurn) else ():
            if result.name == "list_sensors" and not result.is_error:
                return [s["name"] for s in json.loads(result.content)["sensors"]]
    return None


def _needs_a_name(question: str) -> bool:
    first = _plan(question, [], None)
    return first == [("list_sensors", {})]


def _plan(question: str, done: list[str], sensors: list[str] | None) -> list[tuple[str, Any]]:
    """The next tool calls, or none when there is enough to answer."""
    q = question.casefold()

    def about(*words: str) -> bool:
        return any(re.search(rf"\b{word}", q) for word in words)

    if [name for name in done if name != "list_sensors"]:
        return []
    sql = re.search(r"\bselect\b.+", question, re.I | re.S)
    if sql:
        return [("query_readonly", {"sql": sql[0]})]
    if about("advice", "should people", "what should", "safe to", "guidance"):
        group = "school" if about("school", "pupil", "student") else "general"
        band = next((c for word, c in _BANDS if word in q), "unhealthy")
        gas = "no2" if "no2" in q else "co" if about("carbon", "co") else "pm25"
        return [("search_guidance", {"pollutant": gas, "category": band, "group": group})]
    if about("limit", "exceed", "complian", "guideline"):
        code = "us_epa_2024" if about("epa", "us ") else "who_aqg_2021"
        return [("get_compliance", {"standard": code})]
    if about("drift", "fad", "alert", "wrong"):
        tool, every = "get_drift_events", False
    elif about("how many", "which sites", "list", "offline", "silent", "uncalibrated", "never"):
        if about("offline", "silent"):
            state = "offline"
        elif about("uncalibrated", "never"):
            state = "uncalibrated"
        else:
            state = "reference" if about("reference") else "any"
        return [] if done else [("list_sensors", {"state": state})]
    else:
        one_sensor = {
            "explain_calibration": about("explain", "rely", "relies", "depend", "inputs"),
            "get_calibration": about("accura", "calibrat", "trust", "error", "quality"),
            "get_series_stats": about("average", "mean", "highest", "level", "read", "peak"),
        }
        tool = next((name for name, wanted in one_sensor.items() if wanted), "")
        every = about("compare", "between", "vs")
    if not tool:
        return []
    if sensors is None:
        return [] if done else [("list_sensors", {})]
    named = [name for name in sensors if name.casefold() in q]
    if tool == "get_drift_events":
        return [(tool, {"sensor": named[0]} if named else {})]
    return [(tool, {"sensor": name}) for name in named[: 3 if every else 1]]


_BANDS = [
    ("very unhealthy", "very_unhealthy"), ("sensitive groups", "usg"), ("hazardous", "hazardous"),
    ("unhealthy", "unhealthy"), ("moderate", "moderate"), ("good", "good"),
]  # fmt: skip


def _share(value: float) -> str:
    return f"{value * 100:.0f}%"


def _unit(code: str) -> str:
    return _UNITS.get(code, code)


def _sensors(data: dict[str, Any]) -> str:
    network, rows = data["network"], data["sensors"]
    lines = [
        f"The network has {network['sensors']} sensors at {network['sites']} sites. "
        f"{network['online']} are online, {network['reference']} are reference instruments, "
        f"{network['uncalibrated']} have no calibration and {network['drifting']} are drifting."
    ]
    if 0 < data["matching"] < network["sensors"]:
        lines.append(f"{data['matching']} match your question:")
        lines += [f"- {s['name']}, {s['site']}" for s in rows]
    return "\n".join(lines)


def _drift(data: dict[str, Any]) -> str:
    period = f"from {data['from']} to {data['to']}"
    if not data["events"]:
        if data["sensors_checked"]:
            return f"No sensor drifted {period}."
        who = f"{data['sensor']} has no" if data["sensor"] else "No sensor has a"
        return f"{who} calibration, so drift can't be checked."
    lines = [f"I found {data['events_found']} drift alerts {period}."]
    for e in data["events"][:6]:
        line = f"- {e['sensor']} on {e['day']}"
        if "bias" in e:
            line += (
                f": it read {abs(e['bias'])} {_unit(e['unit'])} too {e['reads_too']}, "
                f"{_share(e['bias_share_of_level'])} of the level. "
                f"The likely cause is {e['likely_cause']}."
            )
        lines.append(line)
    return "\n".join(lines)


def _calibration(data: dict[str, Any]) -> str:
    unit = _unit(data["unit"])
    text = (
        f"{data['sensor']} is typically off by {data['typical_error']} {unit} after calibration "
        f"with {data['method']}. A simple line fit would be off by "
        f"{data['typical_error_with_a_simple_line_fit']} {unit}. Its range held the true value "
        f"{_share(data['range_held_the_true_value_share'])} of the time, tested from "
        f"{data['tested_from']} to {data['tested_to']}."
    )
    return text + (" It is drifting now, so check it first." if data["drifting_now"] else "")


def _inputs(data: dict[str, Any]) -> str:
    lines = [f"The {data['method']} calibration of {data['sensor']} relies most on:"]
    return "\n".join(lines + [f"- {i['input']}: {_share(i['share'])}" for i in data["inputs"][:4]])


def _stats(data: dict[str, Any]) -> str:
    unit = _unit(data["unit"])
    text = f"{data['sensor']} averaged {data['mean']} {unit} from {data['from']} to {data['to']}"
    if "mean_range" in data:
        text += f", likely between {data['mean_range']['low']} and {data['mean_range']['high']}"
    text += f". Its highest hour was {data['highest_hour']} {unit} on {data['highest_at_utc']} UTC."
    if not data["calibrated"] and not data["reference_instrument"]:
        text += " It has no calibration, so it can be far off."
    return text


def _compliance(data: dict[str, Any]) -> str:
    if not data["sites"]:
        return f"There is no data to compare with {data['standard']}."
    lines = [f"Days over the limit in {data['standard']}, from {data['from']} to {data['to']}:"]
    return "\n".join(
        lines
        + [
            f"- {s['site']}, {_NAMES.get(s['pollutant'], s['pollutant'])}: {s['days_over']} of "
            f"{s['days_with_data']} days. {_doubt(s)}"
            for s in data["sites"][:8]
        ]
    )


def _doubt(site: dict[str, Any]) -> str:
    if "fewest_possible" not in site:
        return "The sensor has no calibration, so this could be far off."
    if site["fewest_possible"] == site["most_possible"]:
        return "The range allows no other count."
    return f"It could be between {site['fewest_possible']} and {site['most_possible']}."


def _rows(data: dict[str, Any]) -> str:
    lines = [f"The query returned {data['row_count']} rows."]
    return "\n".join(lines + ["- " + ", ".join(map(str, row)) for row in data["rows"][:10]])


def _guidance(data: dict[str, Any]) -> str:
    return "\n".join([*data["official_advice"], f"Source: {data['sources'][0]}"])


_WORDING: dict[str, Callable[[dict[str, Any]], str]] = {
    "list_sensors": _sensors,
    "get_drift_events": _drift,
    "get_calibration": _calibration,
    "explain_calibration": _inputs,
    "get_series_stats": _stats,
    "get_compliance": _compliance,
    "query_readonly": _rows,
    "search_guidance": _guidance,
}
