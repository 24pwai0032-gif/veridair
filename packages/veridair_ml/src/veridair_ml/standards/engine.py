"""Load and apply air-quality standards.

Every band and limit lives in ``configs/*.yaml`` with its official source. Nothing here hard-codes
a threshold, and a config that is inconsistent or has no source fails to load.
"""

from __future__ import annotations

from functools import cache
from importlib.resources import files
from typing import Literal, Self

import numpy as np
import pandas as pd
import yaml
from numpy.typing import ArrayLike
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, model_validator

_EPS = 1e-9


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Category(_Model):
    code: str
    label: str
    color: str = Field(pattern=r"^#[0-9A-Fa-f]{6}$")


class PollutantBands(_Model):
    unit: str
    averaging: str
    decimals: int = Field(ge=0, le=4)
    breakpoints: list[tuple[float, float, int, int, str]]

    @model_validator(mode="after")
    def _contiguous_and_increasing(self) -> Self:
        step = 10.0**-self.decimals
        for c_low, c_high, i_low, i_high, name in self.breakpoints:
            if not (c_low < c_high and i_low < i_high):
                raise ValueError(f"Band {name!r} is not increasing")
        for prev, nxt in zip(self.breakpoints, self.breakpoints[1:], strict=False):
            if abs(nxt[0] - prev[1] - step) > _EPS or nxt[2] != prev[3] + 1:
                raise ValueError(f"Gap or overlap between {prev[4]!r} and {nxt[4]!r}")
        return self


class Guideline(_Model):
    averaging: str
    unit: str
    limit: float = Field(gt=0)
    allowed_exceedances_per_year: int = 0


class Standard(_Model):
    code: str
    name: str
    kind: Literal["index", "guideline", "mapping"]
    version: str
    source_url: HttpUrl
    source_note: str = ""
    verified: bool
    verified_on: str | None = None
    categories: list[Category]
    pollutants: dict[str, PollutantBands] = {}
    guidelines: dict[str, list[Guideline]] = {}
    maps: dict[str, dict[str, str]] = {}

    @model_validator(mode="after")
    def _references_resolve(self) -> Self:
        codes = {c.code for c in self.categories}
        used = {b[4] for p in self.pollutants.values() for b in p.breakpoints}
        used |= {target for m in self.maps.values() for target in m.values()}
        if not used <= codes:
            raise ValueError(f"Undeclared categories: {sorted(used - codes)}")
        body = {"index": self.pollutants, "guideline": self.guidelines, "mapping": self.maps}
        if not body[self.kind]:
            raise ValueError(f"A standard of kind {self.kind!r} needs its own section")
        return self

    @property
    def category_codes(self) -> list[str]:
        """Category codes, from cleanest to most polluted."""
        return [c.code for c in self.categories]


def list_standards() -> list[str]:
    configs = files(__package__) / "configs"
    return sorted(
        p.name.removesuffix(".yaml") for p in configs.iterdir() if p.name.endswith(".yaml")
    )


@cache
def load_standard(code: str) -> Standard:
    if code not in list_standards():
        raise KeyError(f"Unknown standard {code!r}; available: {list_standards()}")
    text = (files(__package__) / "configs" / f"{code}.yaml").read_text(encoding="utf-8")
    return Standard.model_validate(yaml.safe_load(text))


def categorize(values: ArrayLike, standard: Standard, pollutant: str) -> pd.DataFrame:
    """Give each concentration a category and an index value.

    Values must already be in the pollutant's unit and averaging period. They are truncated to the
    standard's precision first. Missing or negative values get no category. Above the last
    breakpoint the top category still applies and the index is extrapolated, as EPA instructs.
    """
    if pollutant not in standard.pollutants:
        raise KeyError(f"{standard.code} has no bands for {pollutant!r}")
    bands = standard.pollutants[pollutant]
    index = values.index if isinstance(values, pd.Series) else None
    raw = np.asarray(values, dtype=float)
    scale = 10.0**bands.decimals
    conc = np.floor(raw * scale + _EPS) / scale
    valid = np.isfinite(conc) & (raw >= 0)

    lows = np.array([b[0] for b in bands.breakpoints])
    band = np.clip(np.searchsorted(lows - _EPS, np.where(valid, conc, 0.0), "right") - 1, 0, None)
    table = np.array([b[:4] for b in bands.breakpoints], dtype=float)[band]
    c_low, c_high, i_low, i_high = table.T
    aqi = np.rint((i_high - i_low) / (c_high - c_low) * (conc - c_low) + i_low)

    names = np.array([b[4] for b in bands.breakpoints], dtype=object)[band]
    names[~valid] = None
    category = pd.Categorical(names, categories=standard.category_codes, ordered=True)
    return pd.DataFrame({"category": category, "index": np.where(valid, aqi, np.nan)}, index=index)


def map_categories(categories: pd.Series, mapping: Standard, source_code: str) -> pd.Series:
    """Collapse one standard's categories into another's, for example EPA into Low/Medium/High."""
    if source_code not in mapping.maps:
        raise KeyError(f"{mapping.code} does not map {source_code!r}")
    mapped = categories.astype(object).map(mapping.maps[source_code])
    return mapped.astype(pd.CategoricalDtype(mapping.category_codes, ordered=True))


def exceeds(values: pd.Series, standard: Standard, pollutant: str, averaging: str) -> pd.Series:
    """True where an averaged concentration is above the guideline; missing stays missing."""
    for rule in standard.guidelines.get(pollutant, []):
        if rule.averaging == averaging:
            return (values > rule.limit).astype("boolean").mask(values.isna())
    raise KeyError(f"{standard.code} has no {averaging} guideline for {pollutant!r}")
