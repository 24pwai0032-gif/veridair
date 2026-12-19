"""Check that every number in an answer came from the data.

The check runs on whole sentences before they are shown, so a made-up number never reaches the
reader. It can't judge the words around a number, and it doesn't see numbers written as words.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any, Final

_MONTHS: Final = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
]
_MONTH = "|".join(f"{m}|{m[:3]}" for m in _MONTHS)
_ISO = re.compile(
    r"\b(\d{4})-(\d{2})(?:-(\d{2}))?(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?(?:Z|\+\d{2}:?\d{2})?"
)
_DAY_FIRST = re.compile(
    rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s+({_MONTH})\b\.?(?:,?\s+(\d{{4}}))?", re.I
)
_MONTH_FIRST = re.compile(
    rf"\b({_MONTH})\b\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?\b(?:,?\s+(\d{{4}}))?", re.I
)
_MONTH_YEAR = re.compile(rf"\b({_MONTH})\b\.?\s+(\d{{4}})\b", re.I)
_NUMBER = re.compile(r"(?<![\w.])[-−]?\d+(?:,\d{3})*(?:\.\d+)?(?:\s?(?:%|percent|per cent))?", re.I)
_LIST_MARK = re.compile(r"^\s*\d{1,2}[.)]\s", re.M)
_TERMS: Final = ["PM2.5", "PM10", "PM₂.₅"]
_SENTENCE_END = re.compile(r"(?<=[.!?؟۔])\s+|\n+")

Date = tuple[int | None, int, int | None]


def _month(name: str) -> int:
    return next(i for i, month in enumerate(_MONTHS, 1) if month.startswith(name.lower()[:3]))


def _take_dates(text: str) -> tuple[set[Date], str]:
    """Every date in the text, and the text without them."""
    found: set[Date] = set()

    def number(value: str | None) -> int | None:
        return int(value) if value else None

    def iso(match: re.Match[str]) -> str:
        found.add((int(match[1]), int(match[2]), number(match[3])))
        return " "

    def day_first(match: re.Match[str]) -> str:
        found.add((number(match[3]), _month(match[2]), int(match[1])))
        return " "

    def month_first(match: re.Match[str]) -> str:
        found.add((number(match[3]), _month(match[1]), int(match[2])))
        return " "

    def month_year(match: re.Match[str]) -> str:
        found.add((int(match[2]), _month(match[1]), None))
        return " "

    text = _DAY_FIRST.sub(day_first, _ISO.sub(iso, text))
    return found, _MONTH_YEAR.sub(month_year, _MONTH_FIRST.sub(month_first, text))


class Grounding:
    """The numbers, dates and names an answer may use."""

    def __init__(self, question: str) -> None:
        self._numbers: set[float] = set()
        self._dates: set[Date] = set()
        self._names: set[str] = set(_TERMS)
        self._add_text(question)

    def add(self, result: Any) -> None:
        """Allow what a tool returned, including how many items each list holds."""
        if isinstance(result, dict):
            for value in result.values():
                self.add(value)
        elif isinstance(result, list):
            self._numbers.add(len(result))
            for value in result:
                self.add(value)
        elif isinstance(result, str):
            self._add_text(result)
            if len(result) <= 80 and re.search(r"\d", result) and re.search(r"[^\W\d]", result):
                self._names.add(result)
        elif isinstance(result, int | float) and not isinstance(result, bool):
            self._numbers.add(float(result))

    def _add_text(self, text: str) -> None:
        dates, rest = _take_dates(text)
        self._dates |= dates
        for token in _NUMBER.findall(rest):
            value, _, share = _parse(token)
            self._numbers |= {value, value / 100} if share else {value}

    def unsupported(self, text: str) -> list[str]:
        """Numbers and dates in the text that don't come from the question or the tools."""
        for name in sorted(self._names, key=len, reverse=True):
            text = text.replace(name, " ")
        dates, rest = _take_dates(_LIST_MARK.sub(" ", text))
        wrong = [_show(d) for d in dates if not any(_same_date(d, known) for known in self._dates)]
        return wrong + [t.strip() for t in _NUMBER.findall(rest) if not self._supports(t)]

    def _supports(self, token: str) -> bool:
        value, decimals, share = _parse(token)
        candidates: Iterable[float] = self._numbers
        if share:
            candidates = [n * 100 for n in self._numbers] + list(self._numbers)
        for known in map(abs, candidates):
            # "3 events" must be an exact count. Rounding to a whole number suits larger values.
            if decimals == 0 and known < 10 and not share and not float(known).is_integer():
                continue
            if abs(known - abs(value)) <= 0.5 * 10**-decimals + 1e-9:
                return True
        return False


def _parse(token: str) -> tuple[float, int, bool]:
    digits = re.sub(r"[^\d.]", "", token).rstrip(".")
    _, _, fraction = digits.partition(".")
    return float(digits), len(fraction), bool(re.search(r"%|per", token, re.I))


def _same_date(shown: Date, known: Date) -> bool:
    """A date may leave out its year or day, but may not contradict the data."""
    return all(a is None or a == b for a, b in zip(shown, known, strict=True))


def _show(date: Date) -> str:
    return "-".join(str(part) for part in date if part is not None)


def split_sentences(text: str) -> tuple[list[str], str]:
    """Finished sentences, with their spacing, and the unfinished rest."""
    sentences, start = [], 0
    for match in _SENTENCE_END.finditer(text):
        if match.end() == len(text) and "\n" not in match[0]:
            break  # more spaces may follow
        sentences.append(text[start : match.end()])
        start = match.end()
    return sentences, text[start:]
