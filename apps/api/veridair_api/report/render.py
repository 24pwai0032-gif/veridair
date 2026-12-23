"""Turn the figures into a page, and the page into a PDF."""

from __future__ import annotations

import logging
import math
import os
import re
import subprocess
import time
from contextlib import redirect_stdout, suppress
from datetime import UTC, date, datetime
from functools import lru_cache, partial
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import yaml
from jinja2 import Environment, FileSystemLoader, StrictUndefined
from markupsafe import Markup

from ..schemas import Language
from ..services.modelling import JobError
from .facts import Facts

log = logging.getLogger(__name__)

HERE = Path(__file__).parent
POLLUTANTS = {"pm25": "PM2.5", "no2": "NO₂", "co": "CO", "o3": "O₃", "nox": "NOₓ", "nmhc": "NMHC"}
UNITS = {"ug/m3": "µg/m³", "mg/m3": "mg/m³"}
RIGHT_TO_LEFT = ("ar", "ur")


@lru_cache(maxsize=1)
def _text() -> dict[str, Any]:
    data: dict[str, Any] = yaml.safe_load((HERE / "text.yaml").read_text(encoding="utf-8"))
    return data


def words(language: Language) -> dict[str, Any]:
    chosen: dict[str, Any] = _text()[language]
    return chosen


def isolate(language: Language, value: object) -> str:
    return f"\u2068{value}\u2069" if language in RIGHT_TO_LEFT else str(value)


def fill(language: Language, template: str, **values: object) -> str:
    """Put values into a sentence. In a right-to-left one, each value keeps its own direction:
    without that, 2026-11-01 comes out as 01-11-2026."""
    return template.format(**{k: isolate(language, v) for k, v in values.items()})


def _names(names: list[str]) -> str:
    shown = ", ".join(names[:8])
    return f"{shown} (+{len(names) - 8})" if len(names) > 8 else shown


def summary(facts: Facts, language: Language) -> list[str]:
    """The fixed wording, used unless a language model wrote a summary that passed its check."""
    lines = words(language)["lines"]
    out = []
    if not facts.limits:
        out.append(lines["no_data"])
    elif facts.days_over == 0:
        out.append(lines["none_over"])
    else:
        worst = facts.limits[0]
        out.append(fill(language, lines["over"], days=facts.days_over))
        out.append(
            fill(
                language,
                lines["worst"],
                site=worst.site,
                pollutant=POLLUTANTS[worst.pollutant],
                days=worst.days_over,
                measured=worst.days_measured,
            )
        )
        if facts.days_over_uncalibrated:
            out.append(
                fill(language, lines["uncalibrated_days"], days=facts.days_over_uncalibrated)
            )
    if names := facts.drifting_now:
        out.append(fill(language, lines["drifting"], names=_names(names)))
    else:
        out.append(lines["no_drift"])
    return out


def actions(facts: Facts, language: Language) -> list[str]:
    text = words(language)["action"]
    needed = {
        "drifting": facts.drifting_now,
        "gaps": facts.gaps,
        # With no reference in the network, there is nothing to place a sensor beside.
        "uncalibrated": facts.uncalibrated if facts.reference else [],
    }
    return [
        fill(language, text[k], names=_names(names)) for k, names in needed.items() if names
    ] or [text["nothing"]]


def _number(value: float) -> str:
    return f"{value:.0f}" if value >= 100 else f"{value:.1f}" if value >= 10 else f"{value:.2f}"


def _plain(value: float) -> str:
    return f"{value:g}"


def _share(value: float) -> str:
    """99.6% of the hours is not all of them, so it never shows as 100%."""
    return f"{min(round(value * 100), 99) if value < 1 else 100}%"


def _licence(name: str) -> str:
    """Creative Commons asks for the address of the licence, which follows from its name."""
    match = re.fullmatch(r"CC (BY[A-Z-]*) (\d\.\d)", name)
    page = match and f"creativecommons.org/licenses/{match[1].lower()}/{match[2]}"
    return f"{name} ({page})" if page else name


def _ceiling(value: float) -> float:
    """A round number with room above the highest point."""
    power = math.pow(10, math.floor(math.log10(max(value, 0.1))))
    steps = (1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12)
    return next(round(s * power, 2) for s in steps if s * power >= value * 1.05)


def chart(facts: Facts, label: str) -> Markup:
    """Daily averages against the limit, as SVG. Days over it are filled, the others hollow.

    Colours are attributes, because WeasyPrint doesn't apply a page's CSS inside an SVG.
    """
    if len(facts.chart) < 2:
        return Markup("")
    limit = facts.limits[0].limit
    days, values = [day for day, _ in facts.chart], [value for _, value in facts.chart]
    first, span = days[0], max((days[-1] - days[0]).days, 1)
    top = _ceiling(max(*values, limit))
    left, width, height = 34, 640, 150

    def x(day: date) -> float:
        return round(left + (day - first).days / span * (width - left - 8), 1)

    def y(value: float) -> float:
        return round(height - value / top * (height - 12), 1)

    parts = []
    for tick in (0, top / 2, top):
        parts.append(
            f'<line x1="{left}" x2="{width}" y1="{y(tick)}" y2="{y(tick)}" stroke="#e3e8ec"/>'
            f'<text x="{left - 6}" y="{y(tick) + 3}" text-anchor="end">{_plain(tick)}</text>'
        )
    # A gap in the data stays a gap in the line.
    path, previous = "", None
    for day, value in facts.chart:
        joined = previous is not None and (day - previous).days == 1
        path += f"{'L' if joined else 'M'}{x(day)} {y(value)}"
        previous = day
    parts.append(f'<path d="{path}" fill="none" stroke="#0b8468" stroke-width="1.5"/>')
    parts.append(
        f'<line x1="{left}" x2="{width}" y1="{y(limit)}" y2="{y(limit)}" '
        'stroke="#c4320a" stroke-width="1.2" stroke-dasharray="5 3"/>'
    )
    for day, value in facts.chart:
        look = 'fill="#c4320a"' if value > limit else 'fill="#fff" stroke="#0b8468"'
        parts.append(f'<circle cx="{x(day)}" cy="{y(value)}" r="2.8" {look}/>')
    for day, anchor in ((days[0], "start"), (days[-1], "end")):
        parts.append(f'<text x="{x(day)}" y="{height + 16}" text-anchor="{anchor}">{day}</text>')
    title = Markup("<title>{}</title>").format(label)
    return Markup(
        f'<svg viewBox="0 0 {width + 4} {height + 20}" role="img" font-size="10" fill="#56616d" '
        f'font-family="Inter, Noto Sans, sans-serif">{title}{"".join(parts)}</svg>'
    )


def to_html(
    facts: Facts, language: Language, *, written: list[str] | None = None, today: date | None = None
) -> str:
    """``written`` replaces the fixed summary and is marked as a language model's work."""
    environment = Environment(
        loader=FileSystemLoader(HERE), autoescape=True, undefined=StrictUndefined
    )
    environment.filters.update(
        number=_number,
        plain=_plain,
        share=_share,
        own=partial(isolate, language),
        unit=lambda u: UNITS.get(u, u),
        gas=POLLUTANTS.__getitem__,
        licence=_licence,
    )
    text = words(language)
    worst = facts.limits[0] if facts.limits else None
    label = (
        fill(
            language,
            text["chart"],
            site=worst.site,
            pollutant=POLLUTANTS[worst.pollutant],
            unit=UNITS.get(worst.unit, worst.unit),
        )
        if worst
        else ""
    )
    return environment.get_template("report.html").render(
        f=facts,
        t=text,
        language=language,
        rtl=language in RIGHT_TO_LEFT,
        fill=partial(fill, language),
        today=today or datetime.now(UTC).date(),
        summary=written or summary(facts, language),
        by_model=bool(written),
        actions=actions(facts, language),
        chart=chart(facts, label),
        chart_label=label,
    )


def _refuse(url: str, *_: Any, **__: Any) -> Any:
    raise ValueError(f"A report loads nothing from outside, but asked for {url}")


def to_pdf(html: str) -> bytes:
    # Imported here because it needs the Pango library, which a Windows laptop rarely has. Then it
    # prints a page of advice, which would alarm people for nothing: Edge can do the job.
    try:
        with redirect_stdout(None):
            from weasyprint import HTML  # type: ignore[import-untyped, unused-ignore]
    except OSError:
        if browser := find_browser():
            return print_in_browser(html, browser)
        raise
    pdf: bytes = HTML(string=html, url_fetcher=_refuse).write_pdf(pdf_variant="pdf/ua-1")
    return pdf


def find_browser() -> Path | None:
    """Edge, which comes with Windows but isn't on the path."""
    folders = [os.environ.get(name) for name in ("ProgramFiles(x86)", "ProgramFiles")]
    edge = [Path(f, "Microsoft/Edge/Application/msedge.exe") for f in folders if f]
    return next((path for path in edge if path.exists()), None)


def print_in_browser(html: str, browser: Path) -> bytes:
    """The page's own security policy keeps the browser from loading anything from outside."""
    with suppress(subprocess.TimeoutExpired):
        for pause in (0, 5, 20):  # Edge prints nothing in the moment it updates itself
            time.sleep(pause)
            if pdf := _print(html, browser):
                return pdf
    raise JobError("Edge didn't print the report. It may be updating. Try again in a few minutes.")


def _print(html: str, browser: Path) -> bytes | None:
    # Edge can hold a file of its profile for a moment after it has finished.
    with TemporaryDirectory(ignore_cleanup_errors=True) as name:
        folder = Path(name)
        page, pdf = folder / "report.html", folder / "report.pdf"
        page.write_text(html, encoding="utf-8")
        command = [
            str(browser),
            "--headless",
            "--disable-gpu",
            "--no-first-run",
            "--no-pdf-header-footer",
            f"--user-data-dir={folder / 'profile'}",
            f"--print-to-pdf={pdf}",
            page.as_uri(),
        ]
        done = subprocess.run(command, check=False, timeout=90, capture_output=True)
        if done.returncode == 0 and pdf.exists():
            return pdf.read_bytes()
    log.warning("Edge printed nothing (exit code %s): %s", done.returncode, done.stderr[-500:])
    return None
