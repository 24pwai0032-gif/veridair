"""Public advice for an air quality category, quoted from official guidance (ADR-007).

No language model writes health advice here. Every line is looked up, so it is the same each time
and can be checked against its source.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import yaml

Persona = Literal["general", "sensitive_group", "outdoor_worker", "school"]
Language = Literal["en", "es", "ar", "ur"]


@dataclass(frozen=True)
class Source:
    title: str
    url: str


@dataclass(frozen=True)
class Advice:
    lines: list[str]
    sources: list[Source]
    unofficial_translation: bool


@lru_cache(maxsize=1)
def _guidance() -> dict[str, Any]:
    text = Path(__file__).with_name("guidance.yaml").read_text(encoding="utf-8")
    data: dict[str, Any] = yaml.safe_load(text)
    return data


def advise(
    category: str, pollutant: str, persona: Persona = "general", language: Language = "en"
) -> Advice:
    """Raises ``KeyError`` when the guidance doesn't cover this pollutant or category."""
    guidance = _guidance()
    if persona == "school":
        chosen = guidance["schools"][category]
    else:
        worker_at_risk = persona == "outdoor_worker" and pollutant == "pm25"
        group = "sensitive" if persona == "sensitive_group" or worker_at_risk else "everyone"
        chosen = guidance["pollutants"][pollutant][category][group]
    statements = [guidance["statements"][name] for name in chosen]
    used = dict.fromkeys(s["source"] for s in statements)
    return Advice(
        lines=[s[language] for s in statements],
        sources=[Source(**guidance["sources"][name]) for name in used],
        unofficial_translation=language != "en",
    )


def covered() -> dict[str, list[str]]:
    """The categories with guidance, for each pollutant."""
    return {name: list(bands) for name, bands in _guidance()["pollutants"].items()}
