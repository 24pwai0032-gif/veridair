"""The demo loader, and the course result reproduced through the API."""

from __future__ import annotations

import os
import urllib.error
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest
from httpx import AsyncClient

from veridair_ml.io import uci

ROOT = Path(__file__).resolve().parents[3]


@pytest.mark.uci
async def test_seed_and_the_course_classifier(
    anonymous: AsyncClient, run_jobs: Callable[[], Awaitable[None]], monkeypatch: pytest.MonkeyPatch
) -> None:
    from veridair_api import seed

    try:
        uci.download(ROOT / "data" / "raw")
    except (OSError, urllib.error.URLError) as error:
        pytest.skip(f"UCI file unavailable: {error}")
    monkeypatch.chdir(ROOT)
    monkeypatch.setitem(os.environ, "DEMO_PASSWORD", "a long enough password")
    await seed.main(research=True)
    await seed.main(research=True)  # running it again replaces the data

    login = {"email": seed.EMAIL, "password": "a long enough password"}
    me = (await anonymous.post("/auth/login", json=login)).json()
    spaces = {w["slug"]: w for w in me["workspaces"]}
    assert {seed.DEMO, seed.RESEARCH} <= set(spaces)
    assert "Simulated" in spaces[seed.DEMO]["data_notice"]
    assert "Research use only" in spaces[seed.RESEARCH]["data_notice"]

    demo = {"X-Workspace-Id": spaces[seed.DEMO]["id"]}
    sensors = {s["name"]: s for s in (await anonymous.get("/sensors", headers=demo)).json()}
    assert sensors["Ring road PM-02"]["drifting"]
    assert not sensors["Campus PM-01"]["drifting"]

    (seeded,) = (await anonymous.get("/models/classifier", headers=demo)).json()
    print({name: r["macro_f1"] for name, r in seeded["result"]["reports"].items()})
    assert seeded["result"]["reports"]["K-NN"]["macro_f1"] > 0.6

    research = {"X-Workspace-Id": spaces[seed.RESEARCH]["id"]}
    sensors = {s["name"]: s for s in (await anonymous.get("/sensors", headers=research)).json()}
    body = {
        "target_sensor_id": sensors["Reference NO2"]["id"],
        "feature_sensor_ids": [s["id"] for n, s in sensors.items() if n.startswith("PT08")],
        "val_start": "2004-11-01",
        "test_start": "2005-01-01",
    }
    response = await anonymous.post("/models/classifier/train", json=body, headers=research)
    assert response.status_code == 202, response.text
    await run_jobs()
    run = (await anonymous.get("/models/classifier", headers=research)).json()[0]
    scores = {name: r["macro_f1"] for name, r in run["result"]["reports"].items()}
    print(scores)
    # Notebook 01 gives 0.566 and 0.664 with one more weather column, absolute humidity.
    assert scores["K-NN"] == pytest.approx(0.566, abs=0.04)
    assert scores["LightGBM"] > scores["K-NN"]


async def test_the_agent_answers_the_golden_questions(
    anonymous: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from veridair_api import evals, seed

    password = "a long enough password"
    login = {"email": seed.EMAIL, "password": password}
    monkeypatch.setitem(os.environ, "DEMO_PASSWORD", password)
    await seed.main(research=False, read_only=True)
    me = (await anonymous.post("/auth/login", json=login)).json()
    demo = {"X-Workspace-Id": next(w["id"] for w in me["workspaces"] if w["slug"] == seed.DEMO)}
    sensor = (await anonymous.get("/sensors", headers=demo)).json()[0]["id"]
    rename = anonymous.patch(f"/sensors/{sensor}", json={"name": "Mine"}, headers=demo)
    assert (await rename).status_code == 403
    assert len((await anonymous.get("/reports", headers=demo)).json()) == 1
    assert evals.report(await evals.run(anonymous, password)) >= evals.PASS_MARK
