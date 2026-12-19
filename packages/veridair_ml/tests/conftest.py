from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from veridair_ml.io import uci

ROOT = Path(__file__).resolve().parents[3]


@pytest.fixture(scope="session")
def uci_raw() -> pd.DataFrame:
    try:
        return uci.load(ROOT / "data" / "raw")
    except OSError as error:
        pytest.skip(f"UCI file unavailable: {error}")


@pytest.fixture
def hourly() -> pd.DataFrame:
    """Forty days of synthetic signals with a daily cycle and a known relation to the target."""
    rng = np.random.default_rng(42)
    index = pd.date_range("2024-01-01", periods=24 * 40, freq="h")
    cycle = np.sin(2 * np.pi * index.hour / 24)
    no2 = 95 + 60 * cycle + rng.normal(0, 8, len(index))
    return pd.DataFrame(
        {
            "s1": 900 + 4 * no2 + rng.normal(0, 20, len(index)),
            "s2": 1500 - 3 * no2 + rng.normal(0, 20, len(index)),
            "temp_c": 15 + 8 * cycle,
            "no2_gt": no2,
        },
        index=index,
    )
