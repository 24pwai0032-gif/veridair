"""Concentration unit conversion at 25 °C and 1 atm."""

from __future__ import annotations

from typing import Final

import numpy as np
from numpy.typing import ArrayLike, NDArray

MOLAR_VOLUME_L: Final = 24.45
MOLAR_MASS_G: Final[dict[str, float]] = {"no2": 46.01, "co": 28.01, "o3": 48.00}

# How many of the family's base unit one of each unit is worth.
_MASS_IN_UG: Final[dict[str, float]] = {"ug/m3": 1.0, "mg/m3": 1000.0}
_RATIO_IN_PPB: Final[dict[str, float]] = {"ppb": 1.0, "ppm": 1000.0}


def convert(values: ArrayLike, pollutant: str, from_unit: str, to_unit: str) -> NDArray[np.float64]:
    """Convert concentrations between mass (ug/m3, mg/m3) and mixing-ratio (ppb, ppm) units."""
    out = np.asarray(values, dtype=float)
    known = _MASS_IN_UG.keys() | _RATIO_IN_PPB.keys()
    for unit in (from_unit, to_unit):
        if unit not in known:
            raise ValueError(f"Unknown unit {unit!r}; expected one of {sorted(known)}")
    if from_unit == to_unit:
        return out

    from_mass, to_mass = from_unit in _MASS_IN_UG, to_unit in _MASS_IN_UG
    out = out * (_MASS_IN_UG[from_unit] if from_mass else _RATIO_IN_PPB[from_unit])
    if from_mass != to_mass:
        if pollutant not in MOLAR_MASS_G:
            raise ValueError(f"{pollutant!r} has no molar mass, so it cannot change unit family")
        ppb_per_ug = MOLAR_VOLUME_L / MOLAR_MASS_G[pollutant]
        out = out * ppb_per_ug if from_mass else out / ppb_per_ug
    return np.asarray(out / (_MASS_IN_UG[to_unit] if to_mass else _RATIO_IN_PPB[to_unit]))
