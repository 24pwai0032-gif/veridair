"""What an official monitor would read at a place, judged by the evidence around it (ADR-014).

Evidence is what official monitors, low-cost sensors and a computer model of the atmosphere say
about the place. How far each is from the truth is learned at official monitors that have such
evidence around them. The tests always use cities that the formula hasn't seen.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import date
from typing import Final, Literal, get_args

import numpy as np
import pandas as pd
from pydantic import BaseModel, ConfigDict
from sklearn.linear_model import QuantileRegressor

Kind = Literal["monitors", "both", "sensors", "model"]
KINDS: Final[tuple[Kind, ...]] = get_args(Kind)

#: The columns that each kind of evidence uses. The first one says how dirty the air seems.
COLUMNS: Final[dict[Kind, tuple[str, ...]]] = {
    "monitors": ("monitors",),
    "both": ("sensors", "model", "sensor_community", "single", "gap"),
    "sensors": ("sensors", "sensor_community", "single"),
    "model": ("model",),
}
#: µg/m³ added before taking logarithms. Otherwise 1 instead of 2 would count as much as 50
#: instead of 100.
OFFSET: Final = 3.0
#: Averages for a day of this much (µg/m³) are faults, so no range goes further.
MOST: Final = 1000.0
CONFIDENCE: Final = 0.9
#: A little more than the confidence, because a new city differs more than a new day does.
LEVEL: Final = 0.92
#: Regions differ in clean air. From here on (µg/m³) they all follow the same line, and share the
#: margin that very dirty days need.
DIRTY: Final = 40.0
DIRTY_AIR: Final = "Dirty air"
#: Regions with fewer cities than this are judged together with the other such regions.
FEWEST_CITIES: Final = 10
ELSEWHERE: Final = "Elsewhere"
#: Name, south, north, west, east. The first box that holds a place is its region.
REGIONS: Final[tuple[tuple[str, float, float, float, float], ...]] = (
    ("South Asia", 5, 38, 60, 98),
    ("East Asia", 24, 55, 98, 150),
    ("East Asia", 21.5, 24, 113, 123),
    ("Southeast Asia", -11, 24, 92, 141),
    ("Europe", 35, 72, -25, 45),
    ("North America", 13, 75, -170, -50),
    ("Oceania", -50, -10, 110, 180),
    ("South America", -56, 13, -82, -34),
)


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Tested(_Model):
    """How the formula did in cities it hadn't seen. Every city counts alike."""

    cities: int
    monitors: int
    days: int
    #: Share of days on which the range held the official value.
    within: float
    #: Median error of the shown value and of the evidence as it is, as a share of the official one.
    error: float
    raw_error: float
    #: A typical range goes from the value divided by this to the value times this.
    width: float


class Formula(_Model):
    """Three sums: the logarithms of the low end, the likely value and the high end."""

    low: dict[str, float]
    middle: dict[str, float]
    high: dict[str, float]
    #: Added to both ends, so that the range also holds in cities it hasn't seen.
    margin: dict[str, float]
    tested: dict[str, Tested]


class Evidence(_Model):
    start: date
    end: date
    monitors: int
    days: int
    offset: float = OFFSET
    dirty: float = DIRTY
    most: float = MOST
    confidence: float = CONFIDENCE
    regions: tuple[tuple[str, float, float, float, float], ...] = REGIONS
    formulas: dict[Kind, Formula]


def region_of(lat: float, lon: float) -> str:
    for name, south, north, west, east in REGIONS:
        if south <= lat < north and west <= lon < east:
            return name
    return ELSEWHERE


def _columns(table: pd.DataFrame, kind: Kind, regions: list[str]) -> pd.DataFrame:
    """``table`` has the evidence in µg/m³: monitors, sensors and model. ``sensor_community`` is the
    share of the sensors from that network, and ``count`` is how many sensors there are."""
    wanted = COLUMNS[kind]
    x = pd.DataFrame(index=table.index)
    for name in ("monitors", "sensors", "model"):
        if name in wanted:
            x[name] = np.log(table[name] + OFFSET)
    if "sensor_community" in wanted:
        x["sensor_community"] = table["sensor_community"].astype(float)
        x["single"] = (table["count"] == 1).astype(float)
    if "gap" in wanted:
        x["gap"] = (x["sensors"] - x["model"]).abs()
    below = (np.log(DIRTY + OFFSET) - x[wanted[0]]).clip(lower=0)
    for region in regions:
        x[region] = below * (table["region"] == region)
    return x


def _sample(table: pd.DataFrame, by: str, rows: int, seed: int) -> pd.DataFrame:
    """Eight days from each monitor, spread from its cleanest to its dirtiest, and up to four more
    very dirty ones. Every region gets about as many rows."""
    mixed = table.sample(frac=1, random_state=seed)
    place = mixed.groupby("monitor")[by].rank(pct=True, method="first")
    eighth = np.minimum((place * 8).astype(int), 7)
    spread = mixed.groupby([mixed["monitor"], eighth]).cumcount() < 1
    extra = mixed[~spread & (mixed[by] >= DIRTY)]
    extra = extra[extra.groupby("monitor").cumcount() < 4]
    chosen = pd.concat([mixed[spread], extra]).sample(frac=1, random_state=seed)
    cities = chosen.groupby("region")["city"].transform("nunique")
    keep = chosen.groupby(["region", "city"]).cumcount() < np.maximum(rows / cities, 8)
    return chosen[keep].sort_index().reset_index(drop=True)


def _weights(table: pd.DataFrame) -> pd.Series:
    """Every region counts alike, and within a region every city does."""
    each = 1 / table.groupby(["region", "city"])["official"].transform("size")
    return each / each.groupby(table["region"]).transform("sum")


def _fit(x: pd.DataFrame, y: pd.Series, weights: pd.Series, quantile: float) -> pd.Series:
    # Without a constant, the value stays about in proportion to the evidence. With one, a few
    # broken sensors pull all very dirty days down.
    used = x.columns[x.nunique() > 1]
    model = QuantileRegressor(quantile=quantile, alpha=0, fit_intercept=False, solver="highs")
    model.fit(x[used], y, sample_weight=weights / weights.mean())
    return pd.Series(model.coef_, used).reindex(x.columns).fillna(0.0)


def _city_folds(table: pd.DataFrame, folds: int, seed: int) -> dict[tuple[str, str], int]:
    """A fold for every city. Each region's cities are spread over all folds."""
    cities = table[["region", "city"]].drop_duplicates().sample(frac=1, random_state=seed)
    turn = cities.groupby("region").cumcount() % folds
    return dict(zip(cities.itertuples(index=False, name=None), turn, strict=True))


def _held(table: pd.DataFrame, fold: dict[tuple[str, str], int]) -> Iterator[pd.Series]:
    of = pd.Series(
        [fold[key] for key in zip(table["region"], table["city"], strict=True)], table.index
    )
    for i in sorted(set(fold.values())):
        yield of == i


def _margins(
    table: pd.DataFrame, x: pd.DataFrame, y: pd.Series, by: str, folds: int
) -> dict[str, float]:
    """For each region, and for very dirty days, the smallest margin that would have been enough on
    ``LEVEL`` of the days in unseen cities, counting every city alike."""
    low, high = (1 - CONFIDENCE) / 2, (1 + CONFIDENCE) / 2
    misses = pd.Series(0.0, table.index)
    for held in _held(table, _city_folds(table, folds, seed=2)):
        rest, weights = ~held, _weights(table[~held])
        under = x[held] @ _fit(x[rest], y[rest], weights, low) - y[held]
        over = y[held] - x[held] @ _fit(x[rest], y[rest], weights, high)
        misses[held] = np.maximum(under, over)
    margins = {}
    for name, rows in table.groupby(table["region"].where(table[by] < DIRTY, DIRTY_AIR)):
        city = rows["region"] + rows["city"]
        weight = (1 / city.groupby(city).transform("size")).to_numpy()
        found = misses[rows.index].to_numpy()
        order = np.argsort(found)
        share = np.cumsum(weight[order]) / weight.sum()
        enough = min(int(np.searchsorted(share, LEVEL)), len(order) - 1)
        margins[str(name)] = float(found[order[enough]])
    return margins


def _ends(
    x: pd.DataFrame, y: pd.Series, weights: pd.Series
) -> tuple[pd.Series, pd.Series, pd.Series]:
    low, high = (1 - CONFIDENCE) / 2, (1 + CONFIDENCE) / 2
    return _fit(x, y, weights, low), _fit(x, y, weights, 0.5), _fit(x, y, weights, high)


def fit_evidence(table: pd.DataFrame, kind: Kind, rows: int = 700) -> Formula:
    """Learn a formula from days at official monitors.

    ``table`` needs ``official`` (the monitor's own average for the day), ``monitor`` (its number),
    ``city``, ``region`` and the evidence columns of :func:`_columns`.
    """
    by = COLUMNS[kind][0]
    needed = [c for c in ("monitors", "sensors", "model") if c in COLUMNS[kind]]
    table = table.dropna(subset=needed).reset_index(drop=True)
    cities = table.groupby("region")["city"].transform("nunique")
    table["region"] = table["region"].where(cities >= FEWEST_CITIES, ELSEWHERE)
    regions = sorted(table["region"].unique())

    small = _sample(table, by, rows, seed=1)
    x, y = _columns(small, kind, regions), np.log(small["official"] + OFFSET)
    every = _columns(table, kind, regions)

    seen = pd.DataFrame(0.0, table.index, ["low", "middle", "high"])
    folds = _city_folds(table, 5, seed=1)
    for held, out in zip(_held(table, folds), _held(small, folds), strict=True):
        rest = ~out
        low, middle, high = _ends(x[rest], y[rest], _weights(small[rest]))
        margins = _margins(small[rest], x[rest], y[rest], by, folds=4)
        margin = table.loc[held, "region"].where(table.loc[held, by] < DIRTY, DIRTY_AIR)
        wider = margin.map(margins)
        seen.loc[held, "low"] = every[held] @ low - wider
        seen.loc[held, "middle"] = every[held] @ middle
        seen.loc[held, "high"] = every[held] @ high + wider

    raw = table[by]
    # An official value is shown as it is.
    shown = raw if kind == "monitors" else np.exp(seen["middle"]) - OFFSET
    table["within"] = np.log(table["official"] + OFFSET).between(seen["low"], seen["high"])
    table["error"] = (shown / table["official"] - 1).abs()
    table["raw_error"] = (raw / table["official"] - 1).abs()
    table["width"] = np.exp((seen["high"] - seen["low"]) / 2)

    parts = [
        {str(column): round(float(part), 4) for column, part in end.items()}
        for end in _ends(x, y, _weights(small))
    ]
    groups = [(str(name), rows) for name, rows in table.groupby("region")]
    groups.append((DIRTY_AIR, table[table[by] >= DIRTY]))
    return Formula(
        low=parts[0],
        middle=parts[1],
        high=parts[2],
        margin={k: round(v, 4) for k, v in _margins(small, x, y, by, folds=5).items()},
        tested={name: _tested(rows) for name, rows in groups if len(rows)},
    )


def _tested(rows: pd.DataFrame) -> Tested:
    by_city = rows.groupby(["region", "city"])[["within", "error", "raw_error", "width"]]
    share, middle = by_city.mean(), by_city.median()
    return Tested(
        cities=len(share),
        monitors=rows["monitor"].nunique(),
        days=len(rows),
        within=round(float(share["within"].mean()), 3),
        error=round(float(middle["error"].median()), 3),
        raw_error=round(float(middle["raw_error"].median()), 3),
        width=round(float(middle["width"].median()), 2),
    )


def judge(
    evidence: Evidence, kind: Kind, lat: float, lon: float, row: dict[str, float]
) -> dict[str, float]:
    """The value and its range in µg/m³. The web app does the same in ``lib/world/judge.ts``."""
    formula = evidence.formulas[kind]
    by = COLUMNS[kind][0]
    region = region_of(lat, lon)
    region = region if region in formula.margin else ELSEWHERE
    x = _columns(pd.DataFrame([{**row, "region": region}]), kind, [region]).iloc[0]
    low, value, high = (
        sum(part.get(str(column), 0.0) * float(number) for column, number in x.items())
        for part in (formula.low, formula.middle, formula.high)
    )
    margin = formula.margin[region if row[by] < evidence.dirty else DIRTY_AIR]

    def back(logged: float) -> float:
        return min(max(float(np.exp(logged)) - evidence.offset, 0.0), evidence.most)

    shown = row[by] if kind == "monitors" else back(value)
    return {
        "value": shown,
        "low": min(back(low - margin), shown),
        "high": max(back(high + margin), shown),
    }
