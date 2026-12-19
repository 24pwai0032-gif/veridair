"""Count the days a standard was exceeded, and how sure that count is."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

import pandas as pd

from veridair_ml.standards import Standard, categorize, convert

MIN_HOURS_PER_DAY: Final = 18  # 75% of the day, EPA's completeness rule
_WINDOW_HOURS: Final = {"1h": 1, "8h": 8, "24h": 24}


@dataclass(frozen=True)
class Rule:
    averaging: str
    unit: str
    limit: float
    allowed_per_year: int | None


def rule_for(standard: Standard, pollutant: str) -> Rule | None:
    """Guidelines use their daily limit. An index counts as exceeded above 100."""
    if standard.kind == "guideline":
        for guideline in standard.guidelines.get(pollutant, []):
            if guideline.averaging == "24h":
                return Rule(
                    "24h", guideline.unit, guideline.limit, guideline.allowed_exceedances_per_year
                )
        return None
    if standard.kind == "index" and (bands := standard.pollutants.get(pollutant)):
        limit = next(high for _, high, _, i_high, _ in bands.breakpoints if i_high == 100)
        return Rule(bands.averaging, bands.unit, limit, None)
    return None


def daily_exceedances(
    hourly: pd.DataFrame, standard: Standard, pollutant: str, unit: str, timezone: str
) -> pd.DataFrame:
    """Per local day: mean, category, exceeds, and the lowest and highest plausible answer.

    ``hourly`` has value, lo and hi. Averaging the interval ends assumes the errors in a day all
    point the same way, which is cautious: the true range is usually narrower.
    """
    rule = rule_for(standard, pollutant)
    if rule is None:
        raise ValueError(f"{standard.code} has no daily rule for {pollutant}")
    values = hourly[["value", "lo", "hi"]].copy()
    values["lo"] = values["lo"].fillna(values["value"])
    values["hi"] = values["hi"].fillna(values["value"])
    values = values.apply(lambda c: pd.Series(convert(c, pollutant, unit, rule.unit), c.index))
    values = values.asfreq("h").tz_convert(timezone)

    hours = _WINDOW_HOURS[rule.averaging]
    if hours == 24:
        daily = values.resample("D").mean()
    else:
        rolled = values.rolling(hours, min_periods=max(1, round(hours * 0.75))).mean()
        daily = rolled.resample("D").max()
    enough = values["value"].resample("D").count() >= MIN_HOURS_PER_DAY
    daily = daily[enough].dropna(subset=["value"])

    category: object = None
    if standard.kind == "index":
        category = categorize(daily["value"], standard, pollutant)["category"].to_numpy()
        over = {c: categorize(daily[c], standard, pollutant)["index"] > 100 for c in daily}
    else:
        over = {c: daily[c] > rule.limit for c in daily}
    return pd.DataFrame(
        {
            "mean": daily["value"],
            "exceeds": over["value"].to_numpy(),
            "at_least": over["lo"].to_numpy(),
            "at_most": over["hi"].to_numpy(),
            "category": category,
        },
        index=daily.index,
    )


def current_value(hourly: pd.Series, averaging: str) -> float | None:
    """Trailing mean over the standard's averaging period, ending at the newest hour."""
    hours = _WINDOW_HOURS.get(averaging)
    if hours is None or hourly.empty:
        return None
    window = hourly[hourly.index > hourly.index.max() - pd.Timedelta(hours=hours)].dropna()
    return float(window.mean()) if len(window) >= max(1, round(hours * 0.75)) else None
