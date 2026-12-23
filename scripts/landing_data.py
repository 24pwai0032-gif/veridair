"""Write the landing page's figures. The network is simulated. The calibration is the real one."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

import pandas as pd

from veridair_api.services.exceedance import daily_exceedances
from veridair_ml import simulate
from veridair_ml.calibrate import CalibrationConfig, ModelCard, fit_calibration
from veridair_ml.cleaning import clean, isolated_spikes
from veridair_ml.drift import error_drift
from veridair_ml.standards import load_standard

OUT = Path(__file__).resolve().parents[1] / "apps" / "web" / "lib" / "demo-week.json"
END = datetime(2026, 11, 30, tzinfo=UTC)
DAYS, TRAINING_DAYS, SEED = 150, 126, 4


def calibrated(
    network: pd.DataFrame, sensor: str, reference: str
) -> tuple[pd.DataFrame, ModelCard]:
    """Hours after the training period, so the model has never seen them."""
    site = network[network["sensor"].isin([sensor, reference])]
    wide = site.pivot(index="timestamp", columns="sensor", values="value").asfreq("h")
    weather = site.drop_duplicates("timestamp").set_index("timestamp")[["temp_c", "rh_pct"]]
    inputs = wide[[sensor]].join(weather)
    flags = clean(wide[[sensor]]).flags[sensor]
    inputs[sensor] = inputs[sensor].mask(isolated_spikes(wide[sensor], flags))
    until = inputs.index[0] + pd.Timedelta(days=TRAINING_DAYS)
    config = CalibrationConfig(
        "pm25", "ug/m3", sensor, [sensor], ["temp_c", "rh_pct"], same_unit=True
    )
    result = fit_calibration(inputs.loc[:until], wide[reference].loc[:until], config)
    table = result.predict(inputs).assign(raw=inputs[sensor], reference=wide[reference])
    return table.loc[until:].iloc[1:], result.card


def main() -> None:
    network = simulate.network_csv(simulate.demo_sites(), END, DAYS, SEED)
    after, _ = calibrated(network, "Campus PM-01", "Campus reference PM2.5")
    complete = after.notna().all(axis=1)
    end = after.index.get_loc(after.index[complete.astype(int).rolling(168).sum() >= 160][0]) + 1
    week = after.iloc[end - 168 : end]
    both = week.dropna()
    rmse = {k: float(((both[k] - both["reference"]) ** 2).mean() ** 0.5) for k in ("raw", "value")}

    days = daily_exceedances(after, load_standard("who_aqg_2021"), "pm25", "ug/m3", "Asia/Karachi")
    fading, card = calibrated(network, "Ring road PM-02", "Ring road reference PM2.5")
    alert = error_drift(fading["value"], fading["reference"], *card.expected_error())[-1]
    payload = {
        "rmse": rmse,
        "inside": float(both["reference"].between(both["lo"], both["hi"]).mean()),
        "bias_share": alert.details["bias"] / alert.details["reference_mean"],
        "over_who": {k: int(days[k].sum()) for k in ("exceeds", "at_least", "at_most")}
        | {"days": len(days)},
        "points": [
            [None if pd.isna(v) else round(float(v), 1) for v in row]
            for row in week[["raw", "reference", "value", "lo", "hi"]].to_numpy()
        ],
    }
    text = json.dumps(payload, separators=(",", ":")) + "\n"
    OUT.write_text(text, encoding="utf-8", newline="\n")
    print({k: v for k, v in payload.items() if k != "points"}, payload["points"][-1])


if __name__ == "__main__":
    main()
