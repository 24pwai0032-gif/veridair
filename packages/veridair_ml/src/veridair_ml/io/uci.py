"""UCI Air Quality (id 360): course and research use only, never in a production artefact.

The file is downloaded on first use and is never committed or bundled.
"""

from __future__ import annotations

import hashlib
import io
import urllib.request
import zipfile
from pathlib import Path
from typing import Final

import pandas as pd

URL: Final = "https://archive.ics.uci.edu/static/public/360/air+quality.zip"
SHA256: Final = "d4a64013fb385288a8a48d9d193ca7079b2e1bbddf6f8d458feb8c08ab2b8a2a"
SENTINEL: Final = -200.0

# Reference-analyser columns end in _gt. They are targets and must never be features.
COLUMNS: Final[dict[str, str]] = {
    "CO(GT)": "co_gt",
    "PT08.S1(CO)": "s1_co",
    "NMHC(GT)": "nmhc_gt",
    "C6H6(GT)": "c6h6_gt",
    "PT08.S2(NMHC)": "s2_nmhc",
    "NOx(GT)": "nox_gt",
    "PT08.S3(NOx)": "s3_nox",
    "NO2(GT)": "no2_gt",
    "PT08.S4(NO2)": "s4_no2",
    "PT08.S5(O3)": "s5_o3",
    "T": "temp_c",
    "RH": "rh_pct",
    "AH": "ah",
}
SENSORS: Final = ["s1_co", "s2_nmhc", "s3_nox", "s4_no2", "s5_o3"]
WEATHER: Final = ["temp_c", "rh_pct", "ah"]


def download(cache_dir: Path) -> Path:
    """Fetch the dataset once and check that it is the file this project was built on."""
    path = Path(cache_dir) / "uci_air_quality.zip"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(URL, timeout=60) as response:
            payload = response.read()
        path.write_bytes(payload)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != SHA256:
        raise ValueError(f"{path} is not the expected UCI file (sha256 {digest})")
    return path


def parse(raw: bytes) -> pd.DataFrame:
    """Parse the semicolon-separated, decimal-comma CSV. Sentinels are left for cleaning."""
    frame = pd.read_csv(io.BytesIO(raw), sep=";", decimal=",")
    frame = frame.dropna(axis="columns", how="all").dropna(axis="index", how="all")
    ts = pd.to_datetime(frame["Date"] + " " + frame["Time"], format="%d/%m/%Y %H.%M.%S")
    frame = frame.rename(columns=COLUMNS)[list(COLUMNS.values())].astype(float)
    return frame.set_index(pd.DatetimeIndex(ts, name="ts")).sort_index()


def load(cache_dir: Path) -> pd.DataFrame:
    with zipfile.ZipFile(download(cache_dir)) as archive:
        return parse(archive.read("AirQualityUCI.csv"))
