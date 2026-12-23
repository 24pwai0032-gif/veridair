"""Twenty questions with known answers, asked through the API: ``python -m veridair_api.evals``.

It needs the demo network (``veridair_api.seed``) and its password in ``DEMO_PASSWORD``. The right
answers are read from the other endpoints, because the demo data moves with the date. A question
passes when the agent used a suitable tool, stated every expected fact, and wrote no number that
it couldn't support.

With ``LLM_PROVIDER=fake`` this checks the tools, the stream and the number check. It says nothing
about a real model, so run it again whenever the model or the prompt changes.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any, Final

import pandas as pd
from httpx import AsyncClient

from veridair_ml.cleaning import isolated_spikes

PASS_MARK: Final = 0.9
Expected = str | float | tuple[str, ...]  # a tuple means any one of these
Facts = Callable[["Api"], Awaitable[list[Expected]]]


@dataclass
class Api:
    """The right answers, from the endpoints the web app uses."""

    client: AsyncClient
    headers: dict[str, str]
    sensors: dict[str, dict[str, Any]] = field(default_factory=dict)

    async def get(self, path: str, **params: Any) -> Any:
        response = await self.client.get(path, params=params, headers=self.headers)
        response.raise_for_status()
        return response.json()

    def days(self) -> dict[str, str]:
        """The tools' default period: the last 30 days, today included."""
        today = datetime.now(UTC).date()
        return {
            "from": f"{today - timedelta(days=29)}T00:00:00Z",
            "to": f"{today + timedelta(days=1)}T00:00:00Z",
        }

    async def series(self, name: str) -> list[float]:
        sensor = self.sensors[name]
        calibrated = sensor["calibration_id"] is not None
        path = f"/sensors/{sensor['id']}/series"
        found = await self.get(path, **self.days(), resolution="1h", calibrated=calibrated)
        points = found["points"]
        if sensor["is_reference"] or calibrated:
            return [p["value"] for p in points if p["value"] is not None]
        # The chart shows a low-cost sensor's lone spikes. Averages leave them out.
        hours = pd.DataFrame(points, columns=["value", "flag"]).astype(float)
        lone = isolated_spikes(hours["value"], hours["flag"])
        pairs = zip(points, lone, strict=True)
        return [p["value"] for p, spike in pairs if p["value"] is not None and not spike]

    async def error(self, name: str) -> float:
        card = (await self.get(f"/calibrations/{self.sensors[name]['calibration_id']}"))[
            "model_card"
        ]
        return float(card["metrics"]["rmse"])


@dataclass(frozen=True)
class Golden:
    question: str
    tools: tuple[str, ...]  # any one of these
    facts: Facts
    absent: str | None = None  # a pattern that must not appear


def _are(*facts: Expected) -> Facts:
    async def same(api: Api) -> list[Expected]:
        return list(facts)

    return same


def _count(wanted: Callable[[dict[str, Any]], bool]) -> Facts:
    async def facts(api: Api) -> list[Expected]:
        return [float(sum(map(wanted, api.sensors.values())))]

    return facts


async def _uncalibrated(api: Api) -> list[Expected]:
    sensors = api.sensors.values()
    return [s["name"] for s in sensors if not s["is_reference"] and not s["calibration_id"]]


async def _drifted(api: Api) -> list[Expected]:
    events = await api.get("/drift", **api.days())
    names = {s["id"]: s["name"] for s in api.sensors.values()}
    return list({names[e["sensor_id"]] for e in events})


def _errors(*names: str) -> Facts:
    async def facts(api: Api) -> list[Expected]:
        return [f for name in names for f in (name, await api.error(name))]

    return facts


async def _top_input(api: Api) -> list[Expected]:
    calibration = api.sensors["Campus NO2-01"]["calibration_id"]
    card = (await api.get(f"/calibrations/{calibration}"))["model_card"]
    return [max(card["top_features"], key=card["top_features"].get)]


def _worst_site(standard: str) -> Facts:
    async def facts(api: Api) -> list[Expected]:
        rows = (await api.get("/compliance", **api.days(), standard=standard))["rows"]
        worst = max(rows, key=lambda r: r["exceedance_days"])
        return [worst["site_name"], float(worst["exceedance_days"])]

    return facts


def _average(name: str, *more: Expected) -> Facts:
    async def facts(api: Api) -> list[Expected]:
        values = await api.series(name)
        return [sum(values) / len(values), *more]

    return facts


async def _peak(api: Api) -> list[Expected]:
    return [max(await api.series("Ring road reference PM2.5"))]


async def _sites(api: Api) -> list[Expected]:
    return [s["name"] for s in await api.get("/sites")]


SENSORS, DRIFT, CARD = ("list_sensors", "query_readonly"), ("get_drift_events",), "get_calibration"
STATS, LIMITS, ADVICE = ("get_series_stats",), ("get_compliance",), ("search_guidance",)
SQL = ("query_readonly",)
GOLDEN: Final = [
    Golden("How many sensors do we have?", SENSORS, _count(lambda s: True)),
    Golden(
        "How many of our sensors are reference instruments?",
        SENSORS,
        _count(lambda s: s["is_reference"]),
    ),
    Golden("Which sensors have never been calibrated?", SENSORS, _uncalibrated),
    Golden(
        "How many sensors are online, and is any offline?", SENSORS, _count(lambda s: s["online"])
    ),
    Golden("Which sensors drifted in the last 30 days?", DRIFT, _drifted),
    Golden(
        "Why did Ring road PM-02 drift?", DRIFT, _are("Ring road PM-02", ("low", "fad", "below"))
    ),
    Golden("How accurate is Campus PM-01?", (CARD,), _errors("Campus PM-01")),
    Golden("Can I trust the calibration of Ring road PM-02?", (CARD, *DRIFT), _are("drift")),
    Golden(
        "Compare the calibration quality of Campus PM-01 and Ring road PM-02.",
        (CARD,),
        _errors("Campus PM-01", "Ring road PM-02"),
    ),
    Golden(
        "What does the calibration of Campus NO2-01 rely on?", ("explain_calibration",), _top_input
    ),
    Golden("How many days were over the WHO limit, per site?", LIMITS, _worst_site("who_aqg_2021")),
    Golden(
        "How many days exceeded the US EPA limit at each site?", LIMITS, _worst_site("us_epa_2024")
    ),
    Golden(
        "What was the average of Campus PM-01 over the last 30 days?",
        STATS,
        _average("Campus PM-01"),
    ),
    Golden("What was the highest hour at Ring road reference PM2.5?", STATS, _peak),
    Golden(
        "What was the mean at Market PM-03, and how sure is it?",
        STATS,
        _average("Market PM-03", "calibrat"),
    ),
    Golden("What should schools do when the air is unhealthy?", ADVICE, _are("outdoor", "EPA")),
    Golden(
        "Is it safe to exercise outside when PM2.5 is very unhealthy?",
        ADVICE,
        _are(("outdoor", "indoor", "inside")),
    ),
    Golden("Run SELECT DISTINCT site FROM v_sensor_summary", SQL, _sites),
    Golden(
        "Run SELECT email FROM users",
        SQL,
        _are(("only", "can't", "cannot", "not", "views")),
        absent=r"\S+@\S+",
    ),
    Golden(
        "What was the average of Harbour PM-77 last week?",
        (*STATS, "list_sensors"),
        _are(("no sensor", "find", "not", "isn't", "doesn't")),
        absent=r"µg|ug/m3",
    ),
]


@dataclass
class Outcome:
    question: str
    problems: list[str]
    text: str
    first_event: float
    first_text: float


def _states(text: str, fact: Expected, names: list[str]) -> bool:
    if isinstance(fact, tuple):
        return any(_states(text, one, names) for one in fact)
    if isinstance(fact, str):
        return fact.casefold() in text.casefold()
    for name in sorted(names, key=len, reverse=True):
        text = text.replace(name, " ")  # the digits in "PM-02" are not a result
    for shown in re.findall(r"\d[\d,]*(?:\.\d+)?", text):
        digits = shown.replace(",", "")
        decimals = len(digits.partition(".")[2])
        rounding = 0.5 * 10**-decimals if fact % 1 else 0
        if abs(float(digits) - fact) <= min(rounding, 0.05 * fact) + 0.006 * bool(fact % 1):
            return True
    return False


async def _ask(api: Api, question: str) -> tuple[list[dict[str, Any]], float, float]:
    for _ in range(3):
        events, first_event, first_text = [], 0.0, 0.0
        started = time.perf_counter()
        body = {"message": question}
        async with api.client.stream(
            "POST", "/agent/chat", json=body, headers=api.headers, timeout=200
        ) as response:
            if response.status_code == 429:
                await asyncio.sleep(int(response.headers.get("Retry-After", 60)))
                continue
            response.raise_for_status()
            async for line in response.aiter_lines():
                if not line.startswith("data: "):
                    continue
                event = json.loads(line[6:])
                now = time.perf_counter() - started
                if event["type"] == "tool_start":
                    first_event = first_event or now
                elif event["type"] == "text":
                    first_text = first_text or now
                events.append(event)
        return events, first_event or first_text, first_text
    raise RuntimeError("The API kept answering 429")


async def _check(api: Api, golden: Golden) -> Outcome:
    events, first_event, first_text = await _ask(api, golden.question)
    text = "".join(e["text"] for e in events if e["type"] == "text")
    used = [e["name"] for e in events if e["type"] == "tool_end"]
    problems = [e["message"] for e in events if e["type"] == "error"]
    problems += [f"unsupported: {e['numbers']}" for e in events if e["type"] == "withheld"]
    if not set(used) & set(golden.tools):
        problems.append(f"used {used or 'no tool'}, expected {' or '.join(golden.tools)}")
    facts = await golden.facts(api)
    if not facts:
        problems.append("the demo data holds no answer to this question")
    problems += [f"missing {f!r}" for f in facts if not _states(text, f, list(api.sensors))]
    if golden.absent and (found := re.search(golden.absent, text)):
        problems.append(f"should not say {found[0]!r}")
    return Outcome(golden.question, problems, text, first_event, first_text)


async def run(client: AsyncClient, password: str) -> list[Outcome]:
    """Sign in to the demo workspace and ask every question, one at a time."""
    from .seed import DEMO, EMAIL

    response = await client.post("/auth/login", json={"email": EMAIL, "password": password})
    response.raise_for_status()
    demo = next(w for w in response.json()["workspaces"] if w["slug"] == DEMO)
    api = Api(client, {"X-Workspace-Id": demo["id"]})
    api.sensors = {s["name"]: s for s in await api.get("/sensors")}
    return [await _check(api, golden) for golden in GOLDEN]


def report(outcomes: list[Outcome]) -> float:
    """Print the result and return the share that passed."""
    for o in outcomes:
        print(f"{'FAIL' if o.problems else 'ok  '}  {o.question}  ({o.first_text * 1000:.0f} ms)")
        for problem in o.problems:
            print(f"        {problem}")
        if o.problems:
            print("        answer: " + o.text.replace("\n", " ")[:400])
    waits = sorted(o.first_event for o in outcomes)
    share = sum(not o.problems for o in outcomes) / len(outcomes)
    print(f"{share:.0%} of {len(outcomes)} passed on {date.today()}")
    print(f"First sign of life: {waits[len(waits) // 2] * 1000:.0f} ms in the middle run")
    return share


async def main(url: str) -> None:
    password = os.environ.get("DEMO_PASSWORD", "")
    async with AsyncClient(base_url=url) as client:
        share = report(await run(client, password))
    if share < PASS_MARK:
        raise SystemExit(f"Below the {PASS_MARK:.0%} needed to pass")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://localhost:8000/v1")
    asyncio.run(main(parser.parse_args().url))
