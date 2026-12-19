"""The generic sensor CSV: one row per reading."""

from __future__ import annotations

from dataclasses import dataclass
from typing import IO, Any, Final, get_args
from zoneinfo import available_timezones

import numpy as np
import pandas as pd

from veridair_ml.cleaning import Flag, clean

from ..schemas import Pollutant, Unit

REQUIRED: Final = ["timestamp", "sensor", "value"]
OPTIONAL_TEXT: Final = ["site", "pollutant", "unit", "vendor", "model", "timezone"]
OPTIONAL_NUMBER: Final = ["lat", "lon", "temp_c", "rh_pct"]
MAX_SENSORS: Final = 500
DEFAULT_UNIT: Final = {"pm25": "ug/m3", "co": "ppm"}  # every other gas: ppb


class CsvError(ValueError):
    """A problem the user can fix in their file."""


@dataclass(frozen=True)
class SensorRows:
    name: str
    details: dict[str, Any]
    readings: pd.DataFrame  # value, raw_value, temp_c, rh_pct, quality_flag


def read_csv(file: IO[bytes]) -> pd.DataFrame:
    try:
        frame = pd.read_csv(file, encoding="utf-8-sig", low_memory=False)
    except (pd.errors.ParserError, pd.errors.EmptyDataError, UnicodeDecodeError) as error:
        raise CsvError("This file isn't a readable UTF-8 CSV") from error
    frame.columns = [str(c).strip().lower() for c in frame.columns]
    if missing := [c for c in REQUIRED if c not in frame]:
        raise CsvError(f"Missing columns: {', '.join(missing)}")
    if frame.empty:
        raise CsvError("The file has no rows")

    ts = pd.to_datetime(frame["timestamp"], utc=True, errors="coerce", format="ISO8601")
    if ts.isna().any():
        row = int(ts.isna().to_numpy().argmax())
        raise CsvError(
            f"Row {row + 2}: '{frame['timestamp'].iloc[row]}' isn't an ISO 8601 time, "
            "for example 2026-01-31T14:00:00Z"
        )
    out = pd.DataFrame({"ts": ts, "sensor": frame["sensor"].astype("string").str.strip()})
    if (out["sensor"].isna() | (out["sensor"] == "")).any():
        raise CsvError("Every row needs a sensor name")
    if out["sensor"].nunique() > MAX_SENSORS:
        raise CsvError(f"A file can hold at most {MAX_SENSORS} sensors")
    for column in ["value", *OPTIONAL_NUMBER]:
        source = frame.get(column, pd.Series(np.nan, index=frame.index))
        number = pd.to_numeric(source, errors="coerce")
        if (bad := number.isna() & source.notna()).any():
            row = int(bad.to_numpy().argmax())
            raise CsvError(f"Row {row + 2}: {column} '{source.iloc[row]}' isn't a number")
        out[column] = number.replace([np.inf, -np.inf], np.nan).astype(float)
    for column in OPTIONAL_TEXT:
        text = frame.get(column, pd.Series(pd.NA, index=frame.index))
        out[column] = text.astype("string").str.strip()
    reference = frame.get("reference", pd.Series("", index=frame.index))
    out["reference"] = reference.astype("string").str.lower().isin(["true", "1", "yes"])
    return out


def _interval(index: pd.DatetimeIndex) -> str:
    """Reporting interval as a pandas frequency: whole minutes, and at most an hour."""
    if len(index) < 3:
        return "60min"
    minutes = float(index.to_series().diff().median() / pd.Timedelta(minutes=1))
    return f"{int(np.clip(round(minutes), 1, 60))}min"


def _details(name: str, rows: pd.DataFrame) -> dict[str, Any]:
    first = {
        c: (None if rows[c].isna().all() else rows[c].dropna().iloc[0])
        for c in [*OPTIONAL_TEXT, "lat", "lon"]
    }
    if first["pollutant"]:
        first["pollutant"] = str(first["pollutant"]).lower().replace(".", "")
        if first["pollutant"] not in get_args(Pollutant):
            raise CsvError(f"Sensor {name}: pollutant must be one of {get_args(Pollutant)}")
        first["unit"] = (first["unit"] or DEFAULT_UNIT.get(first["pollutant"], "ppb")).replace(
            "µ", "u"
        )
    if first["unit"] and first["unit"] not in get_args(Unit):
        raise CsvError(f"Sensor {name}: unit must be one of {get_args(Unit)}")
    if first["timezone"] and first["timezone"] not in available_timezones():
        raise CsvError(f"Sensor {name}: '{first['timezone']}' isn't an IANA time zone")
    return first | {"is_reference": bool(rows["reference"].any())}


def split_sensors(frame: pd.DataFrame, sentinel: float | None = None) -> list[SensorRows]:
    """Clean each sensor's rows. The original value stays in ``raw_value``."""
    out = []
    for name, rows in frame.groupby("sensor", sort=True):
        details = _details(str(name), rows)
        numbers = rows.set_index("ts")[["value", "temp_c", "rh_pct"]].sort_index()
        freq = _interval(pd.DatetimeIndex(numbers.index.unique()))
        numbers = numbers.groupby(pd.DatetimeIndex(numbers.index).floor(freq)).mean()
        result = clean(
            numbers,
            sentinel=sentinel,
            max_missing=1.0,
            # A reference value has to be measured, never filled in.
            no_interpolation=["value"] if details["is_reference"] else [],
            freq=freq,
        )
        readings = result.data.assign(
            raw_value=numbers["value"].reindex(result.data.index),
            quality_flag=result.flags["value"],
        )
        measured = readings["quality_flag"] != Flag.MISSING
        out.append(SensorRows(str(name), details, readings[measured]))
    return out
