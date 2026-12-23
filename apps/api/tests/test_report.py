"""The report's wording and layout, and the check on a written summary. No database needed."""

from __future__ import annotations

import contextlib
import os
import re
import subprocess
import zlib
from collections.abc import AsyncIterator, Sequence
from dataclasses import replace
from datetime import date, timedelta
from pathlib import Path
from typing import Any, get_args

import pytest

from veridair_agents.llm import AssistantTurn, LLMError, Reply, ToolSpec, Turn
from veridair_api.report.facts import Calibrated, Drifted, Facts, Limit, Received
from veridair_api.report.render import (
    actions,
    find_browser,
    print_in_browser,
    summary,
    to_html,
    to_pdf,
    words,
)
from veridair_api.report.summary import write_summary
from veridair_api.schemas import Language
from veridair_api.services.modelling import JobError

LANGUAGES = get_args(Language)
FIRST = date(2026, 11, 1)
FACTS = Facts(
    network="Peshawar <b>pilot</b>",
    notice="Simulated data. These are not real measurements.",
    start=FIRST,
    end=date(2026, 11, 30),
    sensors=10,
    reference=3,
    uncalibrated=["Estate PM-05", "Market PM-03"],
    completeness=0.964,
    limits=[
        Limit("Industrial estate", "pm25", 15, "ug/m3", 29, None, None, 30, "uncalibrated"),
        Limit("Ring road", "pm25", 15, "ug/m3", 14, 9, 21, 29, "calibrated"),
        Limit("University campus", "no2", 13.3, "ppb", 0, 0, 0, 30, "reference"),
    ],
    received=[
        Received("Market PM-03", "Old city market", 0.61),
        Received("Campus PM-01", "University campus", 0.995),
    ],
    calibrated=[Calibrated("Ring road PM-02", 2.11, 3.46, 0.86, "ug/m3", date(2026, 11, 25))],
    drifted=[
        Drifted("Ring road PM-02", date(2026, 11, 19), -0.26, "sensor"),
        Drifted("Campus PM-01", date(2026, 11, 7), 0.04, "episode"),
    ],
    drifting_now=["Ring road PM-02"],
    chart=[(FIRST + timedelta(days=d), 14 + (d * 7) % 31) for d in range(30) if d not in (11, 12)],
    standard="WHO Air Quality Guidelines 2021",
    standard_url="https://iris.who.int/handle/10665/345329",
    credits=["City <i>Office</i>, via AirGradient", "AirNow, via OpenAQ and AirGradient"],
    licences=["CC BY-SA 4.0", "US Public Domain"],
)
EMPTY = replace(
    FACTS,
    notice=None,
    completeness=None,
    limits=[],
    received=[],
    calibrated=[],
    drifted=[],
    drifting_now=[],
    uncalibrated=[],
    chart=[],
    credits=[],
    licences=[],
)


def shape(value: Any) -> Any:
    """The keys, list lengths and placeholders, so that no language can miss one."""
    if isinstance(value, dict):
        return {k: shape(v) for k, v in value.items()}
    if isinstance(value, list):
        return [shape(v) for v in value]
    return sorted(re.findall(r"{\w+}", value))


@pytest.mark.parametrize("language", LANGUAGES)
def test_every_language_says_the_same_things(language: Language) -> None:
    assert shape(words(language)) == shape(words("en"))
    assert bool(words(language)["translation"]) == (language != "en")


@pytest.mark.parametrize("language", LANGUAGES)
@pytest.mark.parametrize("facts", [FACTS, EMPTY], ids=["full", "empty"])
def test_it_renders(facts: Facts, language: Language) -> None:
    html = to_html(facts, language, today=date(2026, 12, 1))
    assert "<b>pilot</b>" not in html  # names are typed by users
    direction = "rtl" if language in ("ar", "ur") else "ltr"
    assert f'<html lang="{language}" dir="{direction}">' in html
    assert "{" not in re.sub(r"<style>.*?</style>", "", html, flags=re.S)
    assert ("<svg" in html) == bool(facts.chart)


def test_the_wording_is_honest_about_uncalibrated_sensors() -> None:
    lines = summary(FACTS, "en")
    assert lines[0] == "Days over the WHO daily limit, added up over all sites: 43."
    assert "29 come from sensors without a calibration" in lines[2]
    html = to_html(FACTS, "en")
    assert "Unknown" in html
    assert "9 and 21" in html
    assert "26% too low" in html
    assert ">100%<" not in html  # 99.5% of the hours is not all of them
    assert [a.split(":")[0] for a in actions(FACTS, "en")] == [
        "Check these sensors and calibrate them again",
        "Find out why data is missing",
        "Place these beside a reference for four weeks and calibrate them",
    ]
    assert actions(EMPTY, "en") == ["Nothing needs action now."]
    # Without a reference in the network, there is nothing to calibrate against.
    alone = replace(EMPTY, reference=0, uncalibrated=["Roof PM-01"])
    assert actions(alone, "en") == ["Nothing needs action now."]


def test_the_owners_of_the_data_are_named() -> None:
    html = to_html(FACTS, "en")
    assert "Data: City &lt;i&gt;Office&lt;/i&gt;, via AirGradient; AirNow, via OpenAQ" in html
    assert "CC BY-SA 4.0 (creativecommons.org/licenses/by-sa/4.0); US Public Domain." in html
    assert "Data:" not in to_html(EMPTY, "en")


def test_the_chart_leaves_gaps_open_and_carries_its_own_colours() -> None:
    svg = re.search(r"<svg.*</svg>", to_html(FACTS, "en"))
    assert svg
    path = re.search(r'<path d="([^"]+)" fill="none"', svg[0])
    assert path
    assert path[1].count("M") == 2
    assert "class=" not in svg[0]  # WeasyPrint wouldn't find the styles


def test_values_keep_their_direction_in_right_to_left_text() -> None:
    isolated = "\u20682026-11-01\u2069"
    assert isolated in to_html(FACTS, "ur")
    assert isolated not in to_html(FACTS, "es")


def unpacked(pdf: bytes) -> bytes:
    """The contents of every compressed part."""
    parts = []
    for part in re.finditer(rb"stream\r?\n(.*?)\r?\nendstream", pdf, re.S):
        with contextlib.suppress(zlib.error):
            parts.append(zlib.decompressobj().decompress(part[1]))
    return b"".join(parts)


@pytest.mark.parametrize("language", LANGUAGES)
def test_the_pdf_prints(language: Language, caplog: pytest.LogCaptureFixture) -> None:
    try:
        import weasyprint  # noqa: F401
    except OSError as error:
        if os.environ.get("VERIDAIR_REQUIRE_DB"):
            raise
        pytest.skip(f"Pango is missing: {error}")
    pdf = to_pdf(to_html(FACTS, language, today=date(2026, 12, 1)))
    assert pdf.startswith(b"%PDF-")
    assert b"pdfuaid" in unpacked(pdf)  # tagged, so a screen reader can follow it
    assert [r.message for r in caplog.records if r.levelname == "ERROR"] == []
    if folder := os.environ.get("REPORT_SAMPLES"):
        Path(folder).mkdir(parents=True, exist_ok=True)
        (Path(folder) / f"report-{language}.pdf").write_bytes(pdf)


def test_edge_prints_it_where_pango_is_missing() -> None:
    if (browser := find_browser()) is None:
        pytest.skip("Edge isn't here")
    pdf = print_in_browser(to_html(FACTS, "ur"), browser)
    assert pdf.startswith(b"%PDF-")
    assert len(pdf) > 50_000


@pytest.mark.parametrize("works_at", [1, 3, None])
def test_edge_is_asked_again_when_it_prints_nothing(
    works_at: int | None, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked: list[Path] = []

    def edge(command: list[str], **_: Any) -> subprocess.CompletedProcess[bytes]:
        [pdf] = [Path(part.partition("=")[2]) for part in command if "--print-to-pdf=" in part]
        asked.append(pdf)
        if len(asked) == works_at:
            pdf.write_bytes(b"%PDF-")
        return subprocess.CompletedProcess(command, 0, b"", b"")

    monkeypatch.setattr("veridair_api.report.render.subprocess.run", edge)
    monkeypatch.setattr("veridair_api.report.render.time.sleep", lambda seconds: None)
    if works_at:
        assert print_in_browser("<p>", Path("msedge.exe")) == b"%PDF-"
    else:
        with pytest.raises(JobError, match="Try again"):
            print_in_browser("<p>", Path("msedge.exe"))
    assert len(asked) == (works_at or 3)
    assert len({pdf.parent for pdf in asked}) == len(asked)  # a stuck Edge keeps its own folder


def test_the_page_may_load_nothing_from_outside() -> None:
    assert "content=\"default-src 'none'; style-src 'unsafe-inline'\"" in to_html(FACTS, "en")


class Writer:
    def __init__(self, text: str, stop: Any = "done", error: Exception | None = None) -> None:
        self.text, self.stop, self.error = text, stop, error

    async def stream(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolSpec], may_call: bool
    ) -> AsyncIterator[str | Reply]:
        if self.error:
            raise self.error
        yield self.text
        yield Reply(AssistantTurn(self.text), self.stop)


async def test_a_written_summary_is_checked() -> None:
    good = (
        "The network counted 43 days over the limit. Industrial estate had 29 of them, but its "
        "sensor has no calibration. Ring road PM-02 reads 26% too low since 2026-11-19."
    )
    assert await write_summary(Writer(good), FACTS, "en") == [good]
    assert await write_summary(Writer(good + " That is 12% worse."), FACTS, "en") == [good]
    made_up = "There were 57 bad days. Costs rose by 900 dollars. Ring road is fine."
    assert await write_summary(Writer(made_up), FACTS, "en") is None
    assert await write_summary(Writer(good, "length"), FACTS, "en") is None
    assert await write_summary(Writer("", error=LLMError("busy")), FACTS, "en") is None
    assert words("en")["model_note"] in to_html(FACTS, "en", written=[good])
