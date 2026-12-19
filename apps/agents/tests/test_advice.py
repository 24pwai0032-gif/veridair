from __future__ import annotations

import re
from typing import get_args

import pytest

from veridair_agents.advice import Language, Persona, _guidance, advise, covered
from veridair_ml.standards import load_standard

ARABIC = re.compile(r"[\u0600-\u06ff]")


def test_every_category_has_two_to_four_lines_at_most_for_everyone() -> None:
    epa = load_standard("us_epa_2024")
    assert set(covered()) == set(epa.pollutants)
    codes = [c.code for c in epa.categories]
    for pollutant, bands in covered().items():
        assert bands == codes
        for category in bands:
            for persona in get_args(Persona):
                for language in get_args(Language):
                    advice = advise(category, pollutant, persona, language)
                    assert 1 <= len(advice.lines) <= 4
                    assert all(s.url.startswith("https://") for s in advice.sources)
                    written = all(ARABIC.search(line) for line in advice.lines)
                    assert written == (language in ("ar", "ur"))


def test_each_statement_is_used_and_fully_translated() -> None:
    guidance = _guidance()
    groups = [g for p in guidance["pollutants"].values() for c in p.values() for g in c.values()]
    used = {name for names in [*groups, *guidance["schools"].values()] for name in names}
    assert used == set(guidance["statements"])
    for statement in guidance["statements"].values():
        assert set(statement) == {"source", "en", "es", "ar", "ur"}


def test_advice_gets_stricter_for_people_at_risk() -> None:
    general = advise("unhealthy", "pm25").lines
    worker = advise("unhealthy", "pm25", "outdoor_worker").lines
    assert general == [
        "Keep outdoor activities shorter and less intense. Go inside if you have symptoms."
    ]
    assert worker[0].startswith("Sensitive groups: Consider rescheduling")


def test_unknown_input_raises() -> None:
    with pytest.raises(KeyError):
        advise("unhealthy", "o3")
