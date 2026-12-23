"""Grade a calibrated sensor against the EPA performance targets."""

from __future__ import annotations

from functools import cache
from importlib.resources import files
from typing import Any, TypedDict

import numpy as np
import pandas as pd
import yaml
from scipy.stats import linregress

from .units import convert


@cache
def load_targets() -> dict[str, dict[str, Any]]:
    text = (files(__package__) / "sensor_targets.yaml").read_text(encoding="utf-8")
    return dict(yaml.safe_load(text))


class TargetCheck(TypedDict):
    value: float
    passed: bool


class TargetResult(TypedDict):
    source: str
    source_url: str
    unit: str
    averaging: str
    n: int
    checks: dict[str, TargetCheck]
    passed: bool


def check_targets(
    reference: pd.Series, sensor: pd.Series, pollutant: str, unit: str
) -> TargetResult | None:
    """Compare paired hourly values with EPA's base-testing targets, in EPA's unit and averaging.

    Returns None when EPA has no target for the pollutant, when there are too few periods, or when
    the reference never moved, because then there is no slope.
    """
    target = load_targets().get(pollutant)
    if target is None or unit == "raw":
        return None
    pair = pd.DataFrame({"reference": reference, "sensor": sensor}).dropna()
    if target["averaging"] == "24h":
        daily = pair.resample("D")
        pair = daily.mean()[daily["sensor"].count() >= 18]  # 75% of the day
    if len(pair) < 10 or np.isclose(pair["reference"].min(), pair["reference"].max()):
        return None
    x = convert(pair["reference"], pollutant, unit, target["unit"])
    y = convert(pair["sensor"], pollutant, unit, target["unit"])
    fit = linregress(x, y)
    rmse = float(np.sqrt(np.mean((y - x) ** 2)))
    nrmse = 100 * rmse / float(np.mean(x))
    low, high = target["slope"]
    floor, ceiling = target["intercept"]
    checks: dict[str, TargetCheck] = {
        "slope": {"value": float(fit.slope), "passed": bool(low <= fit.slope <= high)},
        "intercept": {
            "value": float(fit.intercept),
            "passed": bool(floor <= fit.intercept <= ceiling),
        },
        "r2": {"value": float(fit.rvalue**2), "passed": bool(fit.rvalue**2 >= target["r2_min"])},
        "rmse": {
            "value": rmse,
            "passed": bool(
                rmse <= target["rmse_max"] or nrmse <= target.get("nrmse_max_pct", -np.inf)
            ),
        },
    }
    return {
        "source": target["source"],
        "source_url": target["source_url"],
        "unit": target["unit"],
        "averaging": target["averaging"],
        "n": len(pair),
        "checks": checks,
        "passed": all(c["passed"] for c in checks.values()),
    }
