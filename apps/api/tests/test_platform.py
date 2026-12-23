"""The main path on a real database: upload, ingest, calibrate, chart, drift, compliance."""

from __future__ import annotations

import asyncio
import gc
import io
import json
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import asyncpg
import numpy as np
import pandas as pd
import pytest
from httpx import AsyncClient

from veridair_ml import simulate

NewClient = Callable[[], Awaitable[AsyncClient]]
RunJobs = Callable[[], Awaitable[None]]
DAYS, SEED = 120, 4
NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)


@dataclass
class Network:
    client: AsyncClient
    sensors: dict[str, dict[str, Any]]
    upload: dict[str, Any]
    calibration_events: list[dict[str, Any]]

    def id(self, name: str) -> str:
        return str(self.sensors[name]["id"])


_built: Network | None = None


async def upload(client: AsyncClient, frame: pd.DataFrame, **form: Any) -> str:
    content = frame.to_csv(index=False).encode()
    files = {"file": ("readings.csv", io.BytesIO(content), "text/csv")}
    response = await client.post("/datasets", files=files, data=form)
    assert response.status_code == 202, response.text
    return str(response.json()["job_id"])


async def finished(client: AsyncClient, job_id: str) -> dict[str, Any]:
    job = (await client.get(f"/jobs/{job_id}")).json()
    assert job["status"] == "succeeded", job
    return dict(job)


async def watch(client: AsyncClient, job_id: str) -> list[dict[str, Any]]:
    response = await client.get(f"/jobs/{job_id}/events", timeout=120)
    assert response.headers["content-type"].startswith("text/event-stream")
    lines = response.text.splitlines()
    return [json.loads(line[6:]) for line in lines if line.startswith("data: ")]


@pytest.fixture
async def network(app: object, run_jobs: RunJobs, new_client: NewClient) -> Network:
    """One uploaded and calibrated network, built once and shared by the read-only tests."""
    global _built
    if _built is None:
        client = await new_client()
        frame = simulate.network_csv(simulate.demo_sites(), NOW, DAYS, SEED)
        frame["timezone"] = "Asia/Karachi"
        job_id = await upload(client, frame)
        await run_jobs()
        job = await finished(client, job_id)
        sensors = {s["name"]: s for s in (await client.get("/sensors")).json()}
        events: list[dict[str, Any]] = []
        for sensor, reference, days in (
            ("Campus PM-01", "Campus reference PM2.5", DAYS - 14),
            ("Ring road PM-02", "Ring road reference PM2.5", DAYS - 20),
        ):
            body = {
                "reference_sensor_id": sensors[reference]["id"],
                "trained_to": (NOW - timedelta(days=DAYS - days)).isoformat(),
            }
            response = await client.post(
                f"/sensors/{sensors[sensor]['id']}/calibrations", json=body
            )
            assert response.status_code == 202, response.text
            job_id = response.json()["job_id"]
            watching = asyncio.create_task(watch(client, job_id))
            await asyncio.sleep(0.2)
            await run_jobs()
            events = await asyncio.wait_for(watching, 30)
            await finished(client, job_id)
        sensors = {s["name"]: s for s in (await client.get("/sensors")).json()}
        # A fresh client with the same session, because fixtures close the ones they opened.
        mine = AsyncClient(transport=client._transport, base_url=client.base_url)
        mine.cookies.update(client.cookies)
        _built = Network(mine, sensors, job, events)
    return _built


async def test_upload_creates_the_network(network: Network) -> None:
    assert network.upload["result"]["sensors"] == 10
    assert network.upload["result"]["outliers"] > 0
    sites = (await network.client.get("/sites")).json()
    assert len(sites) == 5
    assert {s["timezone"] for s in sites} == {"Asia/Karachi"}
    assert all(s["online"] for s in network.sensors.values())


async def test_calibration_streams_its_progress(network: Network) -> None:
    stages = [e["stage"] for e in network.calibration_events]
    for stage in ("Prepare", "Train", "Validate", "Conformalize", "Score", "Done"):
        assert stage in stages, stages
    shares = [e["progress"] for e in network.calibration_events]
    assert shares == sorted(shares)
    assert network.calibration_events[-1]["status"] == "succeeded"


async def test_calibration_beats_the_raw_sensor(network: Network) -> None:
    path = f"/sensors/{network.id('Campus PM-01')}/calibrations"
    (calibration,) = (await network.client.get(path)).json()
    card = calibration["model_card"]
    assert calibration["status"] == "active"
    assert card["metrics"]["rmse"] < 0.3 * card["sensor_metrics"]["rmse"]
    assert card["sensor_metrics"]["rmse"] < 20  # its one-hour faults of forty times are left out
    assert 0.75 <= card["uncertainty"]["coverage"] <= 1  # two autocorrelated weeks, target 90%
    assert 100 < len(card["scatter"]) <= 400
    sensor = network.sensors["Campus PM-01"]
    assert sensor["latest"]["calibrated"]
    assert sensor["latest"]["lo"] <= sensor["latest"]["value"] <= sensor["latest"]["hi"]
    assert sensor["category"] in {"good", "moderate", "usg", "unhealthy"}
    # The category follows EPA's 24-hour average, so the page must show that and not the last hour.
    assert sensor["category_hours"] == 24
    recent = {
        "from": (NOW - timedelta(hours=40)).isoformat(),
        "resolution": "1h",
        "calibrated": True,
    }
    response = await network.client.get(f"/sensors/{sensor['id']}/series", params=recent)
    hourly = [p["value"] for p in response.json()["points"]][-24:]
    measured = [value for value in hourly if value is not None]
    assert sensor["category_value"] == pytest.approx(np.mean(measured), rel=0.001)


async def test_a_new_calibration_replaces_the_old_one(
    new_client: NewClient, run_jobs: RunJobs
) -> None:
    client = await new_client()
    frame = simulate.network_csv(simulate.demo_sites()[1:2], NOW, 45)
    await upload(client, frame)
    await run_jobs()
    sensors = {s["name"]: s["id"] for s in (await client.get("/sensors")).json()}
    path = f"/sensors/{sensors['Ring road PM-02']}/calibrations"
    body = {"reference_sensor_id": sensors["Ring road reference PM2.5"]}
    for _ in range(2):
        job_id = (await client.post(path, json=body)).json()["job_id"]
        await run_jobs()
        await finished(client, job_id)
    assert [c["status"] for c in (await client.get(path)).json()] == ["active", "superseded"]

    # Readings that arrive later are calibrated as they land.
    later = simulate.network_csv(simulate.demo_sites()[1:2], NOW + timedelta(hours=48), 47, 7)
    job_id = await upload(client, later[later["timestamp"] > NOW])
    await run_jobs()
    assert (await finished(client, job_id))["result"]["calibrated"] > 20


async def test_series_is_capped_marked_and_fast(network: Network) -> None:
    sensor = network.id("Campus PM-01")
    timings = []
    for i in range(40):
        params: dict[str, Any] = {
            "from": (NOW - timedelta(days=90, minutes=i)).isoformat(),  # never the same cache key
            "to": NOW.isoformat(),
            "calibrated": i % 2 == 1,
        }
        started = time.perf_counter()
        response = await network.client.get(f"/sensors/{sensor}/series", params=params)
        timings.append((time.perf_counter() - started) * 1000)
        assert response.status_code == 200, response.text
        series = response.json()
        assert series["resolution"] == "1h"
        assert 1500 < len(series["points"]) <= 2000
    assert any(p["value"] is None for p in series["points"])  # the outage stays visible
    p95 = float(np.percentile(timings, 95))
    print(f"\nseries p95 for 90 days, no cache: {p95:.0f} ms")
    assert p95 < 150, f"p95 was {p95:.0f} ms"
    # Without this, one answer in 25 waits 200 ms, and the check above fails now and then.
    assert gc.get_freeze_count() > 100_000


async def test_daily_series_covers_old_uploads(network: Network) -> None:
    params = {"from": (NOW - timedelta(days=DAYS)).isoformat(), "resolution": "1d"}
    path = f"/sensors/{network.id('Park PM-04')}/series"
    points = (await network.client.get(path, params=params)).json()["points"]
    assert len([p for p in points if p["value"] is not None]) > DAYS - 5
    missing = await network.client.get(path, params={"calibrated": True})
    assert missing.status_code == 404
    backwards = {"from": NOW.isoformat(), "to": (NOW - timedelta(days=1)).isoformat()}
    assert (await network.client.get(path, params=backwards)).status_code == 422


async def test_the_fading_sensor_is_flagged_and_can_be_acknowledged(network: Network) -> None:
    assert network.sensors["Ring road PM-02"]["drifting"]
    assert not network.sensors["Campus PM-01"]["drifting"]
    sensor = network.id("Ring road PM-02")
    events = (await network.client.get("/drift", params={"sensor_id": sensor})).json()
    assert events[0]["kind"] == "error_drift"
    assert events[0]["score"] > events[0]["threshold"]
    assert events[0]["details"]["bias"] < -2  # it reads low, which is what fading looks like
    error = (await network.client.get(f"/sensors/{sensor}/error")).json()
    assert any(p["alert"] for p in error["points"])
    first = next(p for p in error["points"] if p["day"] == events[0]["detected_at"][:10])
    assert first["threshold"] == pytest.approx(events[0]["threshold"])

    done = await network.client.post(f"/drift/{events[0]['id']}/ack")
    assert done.json()["acknowledged_at"]


async def test_compliance_says_what_each_count_rests_on(network: Network) -> None:
    response = await network.client.get("/compliance", params={"standard": "who_aqg_2021"})
    body = response.json()
    rows = {(r["site_name"], r["pollutant"]): r for r in body["rows"]}
    assert rows[("University campus", "pm25")]["basis"] == "reference"
    assert rows[("Industrial estate", "pm25")]["basis"] == "uncalibrated"
    for row in rows.values():
        assert row["exceedance_days_low"] <= row["exceedance_days"] <= row["exceedance_days_high"]
        assert row["days_with_data"] > DAYS - 10
    dirty, clean = rows[("Industrial estate", "pm25")], rows[("Riverside park", "pm25")]
    assert dirty["exceedance_days"] > clean["exceedance_days"]
    assert dirty["limit"] == 15
    # One-hour spikes of forty times the normal level must not turn into bad days.
    assert all(d["mean"] < 150 for d in body["days"])
    assert len(body["days"]) == sum(r["days_with_data"] for r in rows.values())


async def test_daily_categories_and_sparklines(network: Network) -> None:
    sensor = network.id("Campus PM-01")
    days = (await network.client.get(f"/sensors/{sensor}/days")).json()
    assert 80 < len(days) <= 91
    assert {d["category"] for d in days} <= {"good", "moderate", "usg", "unhealthy"}
    assert all(d["exceeds"] == (d["category"] in {"usg", "unhealthy"}) for d in days)
    # The site is five hours ahead of UTC, so its day starts at 19:00 the evening before.
    assert all(d["start"].endswith("T19:00:00Z") for d in days)
    guideline = {"standard": "who_aqg_2021"}
    days = (await network.client.get(f"/sensors/{sensor}/days", params=guideline)).json()
    assert {d["category"] for d in days} == {None}

    trends = (await network.client.get("/trends", params={"days": 7})).json()
    assert len(trends) == 10
    for trend in trends:
        assert 28 <= len(trend["values"]) <= 30
        assert sum(v is not None for v in trend["values"]) >= 20


async def test_overview_and_public_page(network: Network, anonymous: AsyncClient) -> None:
    overview = (await network.client.get("/overview")).json()
    assert overview["sensors_total"] == overview["sensors_online"] == 10
    assert 90 < overview["completeness_pct"] <= 100
    assert overview["exceedance_days"] <= overview["days_measured"]
    rows = (await network.client.get("/compliance")).json()["rows"]
    assert 0.8 < overview["days_measured"] / (30 * len(rows)) <= 31 / 30

    slug = (await network.client.get("/me")).json()["workspaces"][0]["slug"]
    path = f"/public/{slug}/status"
    assert (await anonymous.get(path)).status_code == 404  # private until the owner says so
    await network.client.patch("/workspace", json={"public_status": True})
    status = (await anonymous.get(path)).json()
    assert len(status["sites"]) == 5
    order = ["good", "moderate", "usg", "unhealthy", "very_unhealthy", "hazardous"]
    ranks = {site["name"]: order.index(site["category"]) for site in status["sites"]}
    assert ranks[status["worst"]] == max(ranks.values())


async def test_one_workspace_cannot_reach_another(
    network: Network, new_client: NewClient, run_jobs: RunJobs
) -> None:
    stranger = await new_client()
    sensor, reference = network.id("Campus PM-01"), network.id("Campus reference PM2.5")
    calibration = network.sensors["Campus PM-01"]["calibration_id"]
    site = network.sensors["Campus PM-01"]["site_id"]
    event = (await network.client.get("/drift")).json()[0]["id"]
    job = network.upload["id"]
    for path in (
        f"/sensors/{sensor}",
        f"/sensors/{sensor}/series",
        f"/sensors/{sensor}/days",
        f"/sensors/{sensor}/calibrations",
        f"/sensors/{sensor}/error",
        f"/calibrations/{calibration}",
        f"/jobs/{job}",
        f"/jobs/{job}/events",
    ):
        assert (await stranger.get(path)).status_code == 404, path
    for path in ("/sites", "/sensors", "/trends", "/drift", "/models/classifier"):
        assert (await stranger.get(path)).json() == [], path
    assert (await stranger.get("/compliance")).json()["rows"] == []
    assert (await stranger.get("/overview")).json()["sensors_total"] == 0

    writes = [
        stranger.patch(f"/sensors/{sensor}", json={"name": "Mine now"}),
        stranger.patch(f"/sites/{site}", json={"name": "Mine now"}),
        stranger.post(f"/drift/{event}/ack"),
        stranger.post(f"/sensors/{sensor}/calibrations", json={"reference_sensor_id": reference}),
        stranger.post(
            "/sensors",
            json={"site_id": site, "name": "Spy", "pollutant": "pm25", "unit": "ug/m3"},
        ),
    ]
    for response in await asyncio.gather(*writes):
        assert response.status_code == 404, response.text

    theirs = (await network.client.get("/me")).json()["workspaces"][0]["id"]
    pretending = await stranger.get("/sensors", headers={"X-Workspace-Id": theirs})
    assert pretending.status_code == 404

    # The same sensor name in another workspace is another sensor.
    frame = simulate.network_csv(simulate.demo_sites()[:1], NOW, 3)
    await upload(stranger, frame)
    await run_jobs()
    ids = {s["id"] for s in (await stranger.get("/sensors")).json()}
    assert len(ids) == 4
    assert not ids & {s["id"] for s in network.sensors.values()}


async def test_readonly_views_show_one_workspace(network: Network, database: str) -> None:
    connection = await asyncpg.connect(database.replace("+asyncpg", ""))
    workspace = (await network.client.get("/me")).json()["workspaces"][0]["id"]
    try:
        async with connection.transaction():
            await connection.execute("SET LOCAL ROLE veridair_ro")
            for view in ("v_sensor_summary", "v_drift_events", "v_exceedances"):
                assert await connection.fetchval(f"SELECT count(*) FROM {view}") == 0, view
            await connection.execute("SELECT set_config('app.workspace_id', $1, true)", workspace)
            assert await connection.fetchval("SELECT count(*) FROM v_sensor_summary") == 10
            assert await connection.fetchval("SELECT count(*) FROM v_exceedances") > 1000
        async with connection.transaction():
            await connection.execute("SET LOCAL ROLE veridair_ro")
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await connection.fetch("SELECT * FROM users")
    finally:
        await connection.close()


async def test_viewers_can_look_but_not_change(
    network: Network, new_client: NewClient, database: str
) -> None:
    viewer = await new_client()
    user = (await viewer.get("/me")).json()["id"]
    workspace = (await network.client.get("/me")).json()["workspaces"][0]["id"]
    connection = await asyncpg.connect(database.replace("+asyncpg", ""))
    await connection.execute(
        "INSERT INTO memberships (user_id, workspace_id, role) VALUES ($1, $2, 'viewer')",
        user,
        workspace,
    )
    await connection.close()
    headers = {"X-Workspace-Id": workspace}
    assert len((await viewer.get("/sensors", headers=headers)).json()) == 10
    sensor = network.id("Campus PM-01")
    blocked = await viewer.patch(f"/sensors/{sensor}", json={"name": "No"}, headers=headers)
    assert blocked.status_code == 403
    assert (await viewer.get("/api-keys", headers=headers)).status_code == 403


async def test_api_keys_work_until_revoked(client: AsyncClient, anonymous: AsyncClient) -> None:
    created = (await client.post("/api-keys", json={"label": "Script"})).json()
    headers = {"Authorization": f"Bearer {created['key']}"}
    assert (await anonymous.get("/sensors", headers=headers)).status_code == 200
    assert (await anonymous.get("/api-keys", headers=headers)).status_code == 403
    listed = (await client.get("/api-keys")).json()
    assert [k["label"] for k in listed] == ["Script"]
    assert "key" not in listed[0]
    assert (await client.delete(f"/api-keys/{created['id']}")).status_code == 204
    assert (await anonymous.get("/sensors", headers=headers)).status_code == 401


@pytest.mark.parametrize(
    ("name", "content", "message"),
    [
        ("notes.csv", b"a,b\n1,2\n", "Missing columns"),
        ("bad-time.csv", b"timestamp,sensor,value\nyesterday,A,1\n", "ISO 8601"),
        ("new.csv", b"timestamp,sensor,value\n2026-01-01T00:00:00Z,A,1\n", "pollutant column"),
    ],
)
async def test_a_bad_file_fails_with_a_useful_message(
    client: AsyncClient, run_jobs: RunJobs, name: str, content: bytes, message: str
) -> None:
    response = await client.post("/datasets", files={"file": (name, content, "text/csv")})
    await run_jobs()
    job = (await client.get(f"/jobs/{response.json()['job_id']}")).json()
    assert job["status"] == "failed"
    assert message in job["message"]
    assert (await client.get("/sensors")).json() == []


async def test_only_csv_files_under_the_limit_are_accepted(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from veridair_api.settings import get_settings

    wrong = await client.post("/datasets", files={"file": ("photo.png", b"x", "image/png")})
    assert wrong.status_code == 415
    monkeypatch.setattr(get_settings(), "max_upload_bytes", 1024)
    large = await client.post("/datasets", files={"file": ("big.csv", b"x" * 2048, "text/csv")})
    assert large.status_code == 413


async def test_calibration_requests_are_checked(network: Network) -> None:
    client = network.client
    sensor, reference = network.id("Campus PM-01"), network.id("Campus reference PM2.5")
    cases = [
        (reference, reference, "doesn't need"),
        (sensor, network.id("Market PM-03"), "Choose a reference"),
        (sensor, network.id("Campus reference NO2"), "same pollutant"),
    ]
    for target, against, message in cases:
        response = await client.post(
            f"/sensors/{target}/calibrations", json={"reference_sensor_id": against}
        )
        assert response.status_code == 422
        assert message in response.json()["detail"]


async def test_too_little_data_is_explained(client: AsyncClient, run_jobs: RunJobs) -> None:
    await upload(client, simulate.network_csv(simulate.demo_sites()[1:2], NOW, 10))
    await run_jobs()
    sensors = {s["name"]: s["id"] for s in (await client.get("/sensors")).json()}
    response = await client.post(
        f"/sensors/{sensors['Ring road PM-02']}/calibrations",
        json={"reference_sensor_id": sensors["Ring road reference PM2.5"]},
    )
    await run_jobs()
    job = (await client.get(f"/jobs/{response.json()['job_id']}")).json()
    assert job["status"] == "failed"
    assert "at least 672 hours" in job["message"]


async def test_standards_and_categories(client: AsyncClient) -> None:
    standards = {s["code"]: s for s in (await client.get("/standards")).json()}
    assert {"us_epa_2024", "who_aqg_2021", "course_3band"} <= set(standards)
    assert all(s["source_url"].startswith("https://") for s in standards.values())

    body = {
        "standard": "us_epa_2024",
        "pollutant": "pm25",
        "unit": "ug/m3",
        "averaging": "24h",
        "values": [9.0, 9.1, 34.0, None],
        "half_width": 3,
    }
    results = (await client.post("/categorize", json=body)).json()["results"]
    assert [r["category"] for r in results] == ["good", "moderate", "moderate", None]
    assert results[2]["possible"] == ["moderate", "usg"]
    assert results[2]["confidence"] == "medium"
    hourly = await client.post("/categorize", json=body | {"averaging": "1h"})
    assert hourly.status_code == 422
    assert (await client.post("/categorize", json=body | {"standard": "x"})).status_code == 404


async def test_classifier_refuses_leaks_and_reports_both_models(
    network: Network, run_jobs: RunJobs
) -> None:
    client = network.client
    body = {
        "target_sensor_id": network.id("Campus reference PM2.5"),
        "feature_sensor_ids": [network.id("Campus PM-01"), network.id("Campus NO2-01")],
        "bands": "tertile",
        "val_start": (NOW - timedelta(days=40)).date().isoformat(),
        "test_start": (NOW - timedelta(days=20)).date().isoformat(),
    }
    leak = body | {"feature_sensor_ids": [network.id("Campus reference NO2")]}
    refused = await client.post("/models/classifier/train", json=leak)
    assert refused.status_code == 422
    assert "leaks" in refused.json()["detail"]
    banded = await client.post("/models/classifier/train", json=body | {"bands": "standard"})
    assert banded.status_code == 422

    job_id = (await client.post("/models/classifier/train", json=body)).json()["job_id"]
    await run_jobs()
    run_id = (await finished(client, job_id))["result"]["run_id"]
    result = (await client.get(f"/models/classifier/{run_id}")).json()["result"]
    reports = result["reports"]
    assert {"K-NN", "LightGBM"} <= set(reports)
    assert reports["K-NN"]["macro_f1"] > 0.5
    assert np.array(reports["K-NN"]["confusion"]).shape == (3, 3)
