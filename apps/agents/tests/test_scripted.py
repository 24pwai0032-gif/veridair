"""The stand-in for a language model: which tools it picks, and how it words what they return."""

from __future__ import annotations

import json
from typing import Any

import pytest

from veridair_agents.llm import (
    AssistantTurn,
    Reply,
    ToolCall,
    ToolResult,
    ToolTurn,
    Turn,
    UserTurn,
)
from veridair_agents.scripted import ScriptedClient

NETWORK = {"sensors": 2, "sites": 1, "online": 2, "reference": 1, "uncalibrated": 0, "drifting": 1}
LISTED = {
    "network": NETWORK,
    "matching": 2,
    "sensors": [{"name": "Roof PM-01", "site": "Roof"}, {"name": "Roof reference", "site": "Roof"}],
}


async def reply(*turns: Turn, may_call: bool = True) -> AssistantTurn:
    pieces = [p async for p in ScriptedClient().stream("", turns, [], may_call)]
    last = pieces[-1]
    assert isinstance(last, Reply)
    assert "".join(p for p in pieces if isinstance(p, str)) == last.turn.text
    return last.turn


def result(name: str, content: Any, is_error: bool = False) -> ToolTurn:
    text = content if is_error else json.dumps(content)
    return ToolTurn((ToolResult("call_0", name, text, is_error),))


@pytest.mark.parametrize(
    ("question", "tool", "arguments"),
    [
        ("How many sensors are offline?", "list_sensors", {"state": "offline"}),
        ("Which ones were never calibrated?", "list_sensors", {"state": "uncalibrated"}),
        ("Which sites were over the limit?", "get_compliance", {"standard": "who_aqg_2021"}),
        ("Days over the EPA limit?", "get_compliance", {"standard": "us_epa_2024"}),
        ("SELECT count(*) FROM v", "query_readonly", {"sql": "SELECT count(*) FROM v"}),
        (
            "What should schools do on a hazardous day?",
            "search_guidance",
            {"pollutant": "pm25", "category": "hazardous", "group": "school"},
        ),
        ("What was the average at Roof PM-01?", "list_sensors", {}),
    ],
)
async def test_it_picks_a_tool(question: str, tool: str, arguments: dict[str, str]) -> None:
    (call,) = (await reply(UserTurn(question))).calls
    assert (call.name, call.arguments) == (tool, arguments)


async def test_it_finds_the_sensor_then_asks_about_it() -> None:
    question = UserTurn("How accurate is Roof PM-01?")
    listed = [
        AssistantTurn("", (ToolCall("call_0", "list_sensors", {}),)),
        result("list_sensors", LISTED),
    ]
    (call,) = (await reply(question, *listed)).calls
    assert (call.name, call.arguments) == ("get_calibration", {"sensor": "Roof PM-01"})
    assert not (await reply(question, *listed, may_call=False)).calls
    missing = await reply(UserTurn("How accurate is Attic PM-09?"), *listed)
    assert missing.text.startswith("I couldn't find a sensor with that name")


SITE = {"site": "Roof", "pollutant": "pm25", "days_over": 4, "days_with_data": 30}
RANGED = SITE | {"fewest_possible": 2, "most_possible": 7}
PERIOD = {"from": "2026-11-01", "to": "2026-11-30"}


@pytest.mark.parametrize(
    ("name", "content", "expected"),
    [
        ("list_sensors", LISTED, "The network has 2 sensors at 1 sites."),
        ("list_sensors", {**LISTED, "matching": 1}, "1 match your question:"),
        (
            "get_drift_events",
            {**PERIOD, "events": [], "sensors_checked": 3, "sensor": None},
            "No sensor drifted from 2026-11-01",
        ),
        (
            "get_drift_events",
            {**PERIOD, "events": [], "sensors_checked": 0, "sensor": None},
            "No sensor has a calibration, so drift can't be checked.",
        ),
        (
            "get_drift_events",
            {**PERIOD, "events": [], "sensors_checked": 0, "sensor": "Roof PM-01"},
            "Roof PM-01 has no calibration, so drift can't be checked.",
        ),
        (
            "get_drift_events",
            {
                **PERIOD,
                "events_found": 1,
                "events": [
                    {
                        "sensor": "Roof PM-01", "day": "2026-11-09", "bias": -5.2, "unit": "ug/m3",
                        "reads_too": "low", "bias_share_of_level": 0.21,
                        "likely_cause": "the sensor",
                    }
                ],
            },
            "it read 5.2 µg/m³ too low, 21% of the level",
        ),
        (
            "get_calibration",
            {
                "sensor": "Roof PM-01", "unit": "ug/m3", "typical_error": 2.1, "method": "LightGBM",
                "typical_error_with_a_simple_line_fit": 3.4, "drifting_now": True,
                "range_held_the_true_value_share": 0.88, "tested_from": "2026-11-01",
                "tested_to": "2026-11-20",
            },
            "It is drifting now, so check it first.",
        ),
        (
            "explain_calibration",
            {
                "method": "LightGBM", "sensor": "Roof PM-01",
                "inputs": [{"input": "raw", "share": 0.7}],
            },
            "- raw: 70%",
        ),
        (
            "get_series_stats",
            {
                **PERIOD, "sensor": "Roof PM-01", "unit": "ug/m3", "mean": 21.4,
                "highest_hour": 88.1, "highest_at_utc": "2026-11-03 02:00", "calibrated": False,
                "reference_instrument": False,
            },
            "It has no calibration, so it can be far off.",
        ),
        (
            "get_compliance",
            {**PERIOD, "standard": "WHO", "sites": [SITE]},
            "4 of 30 days. The sensor has no calibration, so this could be far off.",
        ),
        (
            "get_compliance",
            {**PERIOD, "standard": "WHO", "sites": [RANGED]},
            "It could be between 2 and 7.",
        ),
        ("get_compliance", {**PERIOD, "standard": "WHO", "sites": []}, "There is no data"),
        ("query_readonly", {"row_count": 1, "rows": [["Roof", 3]]}, "- Roof, 3"),
        (
            "search_guidance",
            {"official_advice": ["Move activities indoors."], "sources": ["EPA"]},
            "Source: EPA",
        ),
    ],
)  # fmt: skip
async def test_it_words_what_a_tool_returned(name: str, content: Any, expected: str) -> None:
    question = UserTurn("SELECT 1" if name == "query_readonly" else "Hm")
    assert expected in (await reply(question, result(name, content))).text


async def test_errors_and_unknown_questions() -> None:
    failed = await reply(UserTurn("Drift?"), result("get_drift_events", "No such sensor", True))
    assert failed.text == "No such sensor"
    assert "not a language model" in (await reply(UserTurn("Tell me a joke"))).text
