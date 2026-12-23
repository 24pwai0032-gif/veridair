"""Live sensors from AirGradient's map, against recorded response shapes. Nothing real is called."""

from __future__ import annotations

import math
import os
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from itertools import pairwise
from typing import Any

import asyncpg
import httpx
import pytest
from httpx import AsyncClient

from veridair_api.services import ingest, live, sources

RunJobs = Callable[[], Awaitable[None]]
NOW = datetime.now(UTC)
HERE = (34.0, 71.5)
MAP = "/map/api/v1"


def place(location_id: int, name: str, **changes: Any) -> dict[str, Any]:
    return {
        "locationId": location_id,
        "locationName": name,
        "latitude": HERE[0],
        "longitude": HERE[1],
        "ownerName": "City Office",
        "sensorType": "Small Sensor",
        "licenses": ["CC BY-SA 4.0"],
        "provider": "AirGradient",
        "dataSource": "AirGradient",
        "timezone": "Asia/Tashkent",
        "pm25": 40.5,
        "rhum": 40,
        "measuredAt": (NOW - timedelta(minutes=4)).isoformat(),
    } | changes


REFERENCE, BESIDE, ACROSS_TOWN, SILENT, FAR = 1, 2, 3, 4, 5
PLACES = {
    p["locationId"]: p
    for p in (
        place(
            REFERENCE,
            "Embassy",
            sensorType="Reference",
            ownerName=None,
            provider="AirNow",
            dataSource="OpenAQ",
            licenses=["US Public Domain"],
        ),
        place(BESIDE, "  Embassy \n roof ", latitude=HERE[0] + 0.0001),
        place(ACROSS_TOWN, "School", latitude=HERE[0] + 0.05),
        place(SILENT, "Old one", measuredAt=(NOW - timedelta(days=3)).isoformat()),
        # Inside the box around a 25 km circle, and outside the circle
        place(FAR, "Next town", latitude=HERE[0] + 0.2, longitude=HERE[1] + 0.24),
    )
}


class FakeMap:
    """PM2.5 swings over the day, with one jump that lasts 15 minutes.

    As on the real map, an official monitor's hour is named by its end.
    """

    def __init__(self) -> None:
        self.calls: list[httpx.URL] = []
        self.broken: set[int] = set()
        self.jump = (NOW - timedelta(days=1)).replace(minute=15, second=0, microsecond=0)
        self.end = NOW

    def __call__(self, request: httpx.Request) -> httpx.Response:
        url = request.url
        self.calls.append(url)
        if url.host == "geocoding-api.open-meteo.com":
            if url.params["name"] == "Nowhere":
                return httpx.Response(200, json={"generationtime_ms": 0.1})
            found = {"name": "Peshawar", "admin1": "Khyber Pakhtunkhwa", "country": "Pakistan"}
            position = {"latitude": HERE[0], "longitude": HERE[1], "timezone": "Asia/Karachi"}
            return httpx.Response(200, json={"results": [found | position]})
        if url.host == "api.open-meteo.com":
            return httpx.Response(503)
        if url.path == f"{MAP}/measurements/current/area":
            box = {k: float(url.params[k]) for k in ("xmin", "xmax", "ymin", "ymax")}
            assert box["xmin"] < HERE[1] < box["xmax"]
            assert box["ymin"] < HERE[0] < box["ymax"]
            return httpx.Response(200, json={"data": list(PLACES.values()), "total": len(PLACES)})
        location_id = int(url.path.removeprefix(f"{MAP}/locations/").split("/")[0])
        if location_id in self.broken or location_id not in PLACES:
            return httpx.Response(404)
        if url.path.endswith("/measures/history"):
            return httpx.Response(200, json={"data": self._history(location_id, url.params)})
        return httpx.Response(200, json=PLACES[location_id])

    def _history(self, location_id: int, params: httpx.QueryParams) -> list[dict[str, Any]]:
        step = timedelta(minutes=15 if params["bucketSize"] == "15m" else 60)
        at, end = (datetime.fromisoformat(params[k]) for k in ("start", "end"))
        rows = []
        late = timedelta(hours=1 if location_id == REFERENCE else 0)
        while at < min(end, self.end):
            value = self._value(params["measure"], at - late)
            rows.append({"timebucket": at.isoformat(), "value": value})
            at += step
        return rows

    def _value(self, measure: str, at: datetime) -> float | str | None:
        if measure == "atmp":
            return -145.0 if at.hour == 3 else 12.5
        if measure == "rhum":
            return "62.33"
        swing = 40 + 20 * math.sin(at.timestamp() / 86400 * 2 * math.pi)
        return 900.0 if at == self.jump else round(swing, 2)

    def asked(self, location_id: int) -> list[httpx.QueryParams]:
        path = f"{MAP}/locations/{location_id}/measures/history"
        return [url.params for url in self.calls if url.path == path]


RealClient = httpx.AsyncClient


@pytest.fixture
def fake_map(monkeypatch: pytest.MonkeyPatch) -> FakeMap:
    fake = FakeMap()

    async def no_wait(seconds: float) -> None:
        return None

    monkeypatch.setattr(sources.asyncio, "sleep", no_wait)
    return fake


@pytest.fixture
async def online(
    fake_map: FakeMap, client: AsyncClient, database: str, monkeypatch: pytest.MonkeyPatch
) -> FakeMap:
    """The API reaches the fake instead of the internet. No sensor is left from earlier tests."""
    db = await asyncpg.connect(database.replace("+asyncpg", ""))
    await db.execute("UPDATE sensors SET status = 'retired' WHERE external_ref IS NOT NULL")
    await db.close()
    monkeypatch.setattr(
        live.httpx,
        "AsyncClient",
        lambda: RealClient(transport=httpx.MockTransport(fake_map)),
    )
    return fake_map


async def add(client: AsyncClient, run_jobs: RunJobs, ids: list[int], **body: Any) -> Any:
    body = {"location_ids": ids, "days": 30, "timezone": "Asia/Karachi"} | body
    response = await client.post("/connectors/airgradient", json=body)
    assert response.status_code == 202, response.text
    await run_jobs()
    return (await client.get(f"/jobs/{response.json()['job_id']}")).json()


async def refresh() -> None:
    from veridair_api.worker import refresh_live, shutdown, startup

    ctx: dict[str, Any] = {}
    await startup(ctx)
    try:
        await refresh_live(ctx)
    finally:
        await shutdown(ctx)


async def rows_of(database: str, sensor: str) -> list[asyncpg.Record]:
    db = await asyncpg.connect(database.replace("+asyncpg", ""))
    try:
        return await db.fetch("SELECT * FROM readings WHERE sensor_id = $1 ORDER BY ts", sensor)
    finally:
        await db.close()


def test_distance() -> None:
    assert sources.distance_km((34.0151, 71.5249), (33.6844, 73.0479)) == pytest.approx(145, abs=2)
    assert sources.distance_km(HERE, HERE) == 0


def test_credit_names_everyone_on_the_way() -> None:
    assert sources.credit_of(PLACES[REFERENCE]) == (
        "US Public Domain",
        "AirNow, via OpenAQ and AirGradient",
    )
    assert sources.credit_of(PLACES[BESIDE]) == ("CC BY-SA 4.0", "City Office, via AirGradient")
    assert sources.credit_of({"ownerName": "AirGradient"}) == (None, "AirGradient")


async def test_sensors_around_a_place(
    client: AsyncClient, run_jobs: RunJobs, online: FakeMap
) -> None:
    look = {"place": "peshawar", "radius_km": 25}
    found = (await client.get("/connectors/airgradient/nearby", params=look)).json()
    assert found["place"] == "Peshawar, Khyber Pakhtunkhwa, Pakistan"
    assert found["timezone"] == "Asia/Karachi"
    # Nearest first, without the silent one and the one too far away
    assert [s["location_id"] for s in found["sensors"]] == [REFERENCE, BESIDE, ACROSS_TOWN]
    assert [s["is_reference"] for s in found["sensors"]] == [True, False, False]
    assert found["sensors"][1]["name"] == "Embassy roof"
    assert not any(s["linked"] for s in found["sensors"])

    await add(client, run_jobs, [ACROSS_TOWN], days=2)
    found = (await client.get("/connectors/airgradient/nearby", params=look)).json()
    assert [s["linked"] for s in found["sensors"]] == [False, False, True]


async def test_problems_are_explained(client: AsyncClient, online: FakeMap) -> None:
    path = "/connectors/airgradient/nearby"
    unknown = await client.get(path, params={"place": "Nowhere"})
    assert unknown.status_code == 404
    assert "Nowhere" in unknown.json()["detail"]
    assert (await client.get(path, params={"place": "x"})).status_code == 422
    online.end = NOW
    online.__class__ = type("Down", (FakeMap,), {"__call__": lambda *_: httpx.Response(503)})
    down = await client.get(path, params={"place": "Peshawar"})
    assert down.status_code == 502
    assert "busy" in down.json()["detail"]


async def test_live_sensors_arrive_with_their_history(
    client: AsyncClient, run_jobs: RunJobs, online: FakeMap, database: str
) -> None:
    job = await add(client, run_jobs, [ACROSS_TOWN, BESIDE, REFERENCE])
    assert job["status"] == "succeeded", job
    assert job["result"]["sensors"] == 3

    sites = {s["name"]: s for s in (await client.get("/sites")).json()}
    sensors = {s["name"]: s for s in (await client.get("/sensors")).json()}
    assert set(sites) == {"Embassy", "School"}  # the sensor on the roof shares the reference's site
    embassy = sites["Embassy"]
    assert embassy["is_reference"]
    assert embassy["timezone"] == "Asia/Karachi"
    assert embassy["license"] == "US Public Domain; CC BY-SA 4.0"
    assert embassy["attribution"] == (
        "AirNow, via OpenAQ and AirGradient; City Office, via AirGradient"
    )
    roof = sensors["Embassy roof PM2.5"]
    assert roof["site_id"] == embassy["id"]
    assert (roof["vendor"], roof["feed"], roof["online"]) == ("AirGradient", "airgradient", True)
    assert sensors["Embassy PM2.5"]["is_reference"]
    assert sensors["Embassy PM2.5"]["vendor"] is None

    # A reference reports every hour. The others: every 15 minutes, and hourly before that.
    assert {p["bucketSize"] for p in online.asked(REFERENCE)} == {"1h"}
    assert {p["measure"] for p in online.asked(REFERENCE)} == {"pm25"}
    rows = await rows_of(database, roof["id"])
    steps = [b["ts"] - a["ts"] for a, b in pairwise(rows)]
    assert steps == sorted(steps, reverse=True)
    assert set(steps) == {timedelta(hours=1), timedelta(minutes=15)}
    assert rows[0]["rh_pct"] == 62.33  # it came as text
    assert all(r["temp_c"] in (12.5, None) for r in rows)  # -145 °C is a broken sensor

    # The same air at the same time, although the map names the reference's hours by their end.
    truth = {r["ts"]: r["value"] for r in await rows_of(database, sensors["Embassy PM2.5"]["id"])}
    both = [(r["value"], truth[r["ts"]]) for r in rows if r["ts"] in truth and r["value"] < 900]
    assert len(both) > 500
    assert all(ours == theirs for ours, theirs in both)

    span = {k: (NOW - timedelta(days=d)).isoformat() for k, d in (("from", 20), ("to", 8))}
    path = f"/sensors/{roof['id']}/series"
    series = (await client.get(path, params={**span, "resolution": "raw"})).json()
    assert None not in [p["value"] for p in series["points"]]  # a new pace is not a gap


async def test_one_bad_place_adds_nothing(
    client: AsyncClient, run_jobs: RunJobs, online: FakeMap
) -> None:
    job = await add(client, run_jobs, [ACROSS_TOWN, 99])
    assert job["status"] == "failed"
    assert "no such location" in job["message"]
    assert (await client.get("/sensors")).json() == []


async def test_new_readings_arrive_by_themselves(
    client: AsyncClient, run_jobs: RunJobs, online: FakeMap, database: str
) -> None:
    online.end = NOW - timedelta(hours=5)
    await add(client, run_jobs, [BESIDE, ACROSS_TOWN], days=10)
    sensors = {s["name"]: s for s in (await client.get("/sensors")).json()}
    roof, school = sensors["Embassy roof PM2.5"], sensors["School PM2.5"]
    before = await rows_of(database, roof["id"])
    assert [r["ts"] for r in before if r["quality_flag"] == ingest.Flag.OUTLIER] == [online.jump]

    online.calls.clear()
    online.end = NOW
    online.broken = {ACROSS_TOWN}
    await refresh()
    after = await rows_of(database, roof["id"])
    assert NOW - after[-1]["ts"] < timedelta(minutes=15)
    # Only the last hours are asked for again.
    first = min(datetime.fromisoformat(p["start"]) for p in online.asked(BESIDE))
    assert timedelta(hours=3) <= before[-1]["ts"] - first < timedelta(hours=4)
    # The place that failed keeps what it had, and doesn't hold up the others.
    assert len(await rows_of(database, school["id"])) == len(before)

    online.broken = set()
    await client.patch(f"/sensors/{school['id']}", json={"status": "retired"})
    online.calls.clear()
    await refresh()
    assert online.asked(BESIDE)
    assert not online.asked(ACROSS_TOWN)
    await add(client, run_jobs, [ACROSS_TOWN], days=1)
    again = {s["name"]: s for s in (await client.get("/sensors")).json()}
    assert again["School PM2.5"]["id"] == school["id"]
    assert again["School PM2.5"]["status"] == "active"


async def test_an_old_jump_is_still_known_after_an_update(
    client: AsyncClient, run_jobs: RunJobs, online: FakeMap, database: str
) -> None:
    """Judging a value needs the week before it, which an update doesn't download again."""
    online.jump = (NOW - timedelta(hours=2)).replace(minute=30, second=0, microsecond=0)
    await add(client, run_jobs, [BESIDE], days=10)
    (sensor,) = (await client.get("/sensors")).json()
    for _ in range(2):
        rows = {r["ts"]: r for r in await rows_of(database, sensor["id"])}
        assert rows[online.jump]["quality_flag"] == ingest.Flag.OUTLIER
        assert rows[online.jump]["value"] == 900
        await refresh()


@pytest.mark.usefixtures("printer")
async def test_two_real_networks_fill_an_empty_database(
    anonymous: AsyncClient,
    online: FakeMap,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    from veridair_api import seed
    from veridair_api.services.modelling import JobError
    from veridair_api.worker import WorkerSettings, monthly_reports

    login = {"email": seed.EMAIL, "password": "a long enough password"}
    monkeypatch.setitem(os.environ, "DEMO_PASSWORD", login["password"])
    monkeypatch.setattr(seed, "HAMPTON_PLACES", [REFERENCE, BESIDE])

    online.broken = {BESIDE}
    await seed.main(live=True)
    assert capsys.readouterr().out.count("Not finished: AirGradient has no such location") == 2

    async def busy(*_: Any) -> None:
        raise JobError("Edge didn't print the report")

    online.broken = set()
    with monkeypatch.context() as without_printer:
        without_printer.setattr(seed.report, "build", busy)
        await seed.main(live=True)
    printed = capsys.readouterr().out
    assert "Not finished" not in printed
    assert printed.count("Last month's report: Edge didn't print the report") == 2
    ctx: dict[str, Any] = {}
    await WorkerSettings.on_startup(ctx)
    await monthly_reports(ctx)  # the worker makes what is missing when it starts
    await WorkerSettings.on_shutdown(ctx)

    me = (await anonymous.post("/auth/login", json=login)).json()
    slugs = {w["slug"]: w["id"] for w in me["workspaces"]}
    counts = {}
    for slug in (seed.PESHAWAR, seed.HAMPTON):
        headers = {"X-Workspace-Id": slugs[slug]}
        sensors = (await anonymous.get("/sensors", headers=headers)).json()
        reports = (await anonymous.get("/reports", headers=headers)).json()
        status = (await anonymous.get(f"/public/{slug}/status")).json()
        assert all(s["feed"] == "airgradient" and s["online"] for s in sensors)
        # Also a calibrated value, which covers an hour, has the time of its newest reading.
        newest = [s["latest"]["ts"] for s in sensors if not s["is_reference"]]
        assert all(NOW - datetime.fromisoformat(ts) < timedelta(minutes=15) for ts in newest)
        assert status["live"]
        assert "CC BY-SA 4.0" in status["sites"][0]["license"]
        calibrated = sum(s["calibration_id"] is not None for s in sensors)
        counts[slug] = (len(sensors), calibrated, len(reports))
    assert counts == {seed.PESHAWAR: (3, 0, 1), seed.HAMPTON: (2, 1, 1)}

    online.calls.clear()
    await seed.main(live=True)  # every start of the laptop version does this
    assert online.calls == []


async def test_only_editors_can_look_and_add(
    client: AsyncClient, new_client: Callable[[], Awaitable[AsyncClient]], database: str
) -> None:
    viewer = await new_client()
    workspace = (await client.get("/me")).json()["workspaces"][0]["id"]
    db = await asyncpg.connect(database.replace("+asyncpg", ""))
    await db.execute(
        "INSERT INTO memberships (user_id, workspace_id, role) VALUES ($1, $2, 'viewer')",
        (await viewer.get("/me")).json()["id"],
        workspace,
    )
    await db.close()
    headers = {"X-Workspace-Id": workspace}
    look = viewer.get("/connectors/airgradient/nearby?place=Lahore", headers=headers)
    assert (await look).status_code == 403
    body = {"location_ids": [1]}
    assert (
        await viewer.post("/connectors/airgradient", json=body, headers=headers)
    ).status_code == 403
