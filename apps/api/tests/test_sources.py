"""OpenAQ and Open-Meteo, against recorded response shapes. No test calls the real services."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import asyncpg
import httpx
import pytest
from httpx import AsyncClient

from veridair_api.services import ingest, sources

NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
START = NOW - timedelta(days=60)
HOURS = 60 * 24  # more than one page
JUMP = NOW - timedelta(hours=40)
LOCATION: dict[str, Any] = {
    "id": 8118,
    "name": "Test Station",
    "timezone": "Asia/Karachi",
    "isMonitor": True,
    "coordinates": {"latitude": 34.0, "longitude": 71.5},
    "provider": {"id": 1, "name": "Example Agency"},
    "instruments": [{"id": 1, "name": "BAM 1020"}],
    "licenses": [{"name": "CC BY 4.0", "attribution": {"name": "Example City", "url": None}}],
    "sensors": [
        {"id": 1, "parameter": {"name": "pm25", "units": "µg/m³", "displayName": "PM2.5"}},
        {"id": 2, "parameter": {"name": "temperature", "units": "c", "displayName": "T"}},
    ],
}


class FakeServices:
    def __init__(self) -> None:
        self.busy = 1  # answer 429 this many times first
        self.calls: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if request.url.host == "api.open-meteo.com":
            times = [(START + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(HOURS)]
            numbers = {"temperature_2m": [20.0] * HOURS, "relative_humidity_2m": [50.0] * HOURS}
            return httpx.Response(200, json={"hourly": {"time": times, **numbers}})
        if self.busy:
            self.busy -= 1
            return httpx.Response(429, headers={"x-ratelimit-reset": "0"})
        if request.url.path == "/v3/locations/8118":
            return httpx.Response(200, json={"results": [LOCATION]})
        if request.url.path == "/v3/sensors/1/hours":
            params = request.url.params
            wanted = datetime.fromisoformat(params["datetime_from"])
            hours = [START + timedelta(hours=i) for i in range(HOURS)]
            first = (int(params["page"]) - 1) * sources.PAGE_SIZE
            page = [h for h in hours if h >= wanted][first : first + sources.PAGE_SIZE]
            return httpx.Response(200, json={"results": [self._hour(h) for h in page]})
        return httpx.Response(404)

    @staticmethod
    def _hour(at: datetime) -> dict[str, Any]:
        start = at.isoformat().replace("+00:00", "Z")
        value = 900.0 if at == JUMP else 10.0 + at.hour
        return {"value": value, "period": {"datetimeFrom": {"utc": start}}}


@pytest.fixture
def services(monkeypatch: pytest.MonkeyPatch) -> FakeServices:
    async def no_wait(seconds: float) -> None:
        return None

    monkeypatch.setattr(sources.asyncio, "sleep", no_wait)
    return FakeServices()


RealClient = httpx.AsyncClient


def _client(services: FakeServices) -> httpx.AsyncClient:
    return RealClient(transport=httpx.MockTransport(services))


async def test_hours_follow_pages_and_wait_when_busy(services: FakeServices) -> None:
    async with _client(services) as client:
        openaq = sources.OpenAQ("key", client)
        rows = [r async for r in openaq.hours(1, START, datetime.now(UTC))]
    assert len(rows) == HOURS
    assert rows[0] == (START, 10.0 + START.hour)
    assert len(services.calls) == 3  # one refused, then two pages
    assert services.calls[0].headers["X-API-Key"] == "key"


async def test_openaq_problems_are_explained(services: FakeServices) -> None:
    with pytest.raises(sources.SourceError, match="OPENAQ_API_KEY"):
        sources.OpenAQ("", _client(services))
    async with _client(services) as client:
        with pytest.raises(sources.SourceError, match="no such location"):
            await sources.OpenAQ("key", client).location(1)
    refuse = httpx.MockTransport(lambda request: httpx.Response(401))
    async with httpx.AsyncClient(transport=refuse) as client:
        with pytest.raises(sources.SourceError, match="rejected the API key"):
            await sources.OpenAQ("key", client).location(1)


def test_licence_and_credit_are_kept() -> None:
    assert sources.licence_of(LOCATION) == (
        "CC BY 4.0",
        "Example City, Example Agency, via OpenAQ",
    )
    assert sources.licence_of({}) == (None, "OpenAQ")


async def test_readings_survive_without_weather() -> None:
    down = httpx.MockTransport(lambda request: httpx.Response(503))
    async with httpx.AsyncClient(transport=down) as client:
        assert await sources.weather(client, 34, 71.5, START) is None


async def test_openaq_location_becomes_a_credited_site(
    client: AsyncClient,
    run_jobs: Callable[[], Awaitable[None]],
    services: FakeServices,
    monkeypatch: pytest.MonkeyPatch,
    database: str,
) -> None:
    from veridair_api.settings import get_settings

    unset = await client.post("/connectors/openaq", json={"location_ids": [8118]})
    assert unset.status_code == 503

    monkeypatch.setattr(get_settings(), "openaq_api_key", "key")
    monkeypatch.setattr(ingest.httpx, "AsyncClient", lambda: _client(services))
    response = await client.post("/connectors/openaq", json={"location_ids": [8118], "days": 60})
    await run_jobs()
    job = (await client.get(f"/jobs/{response.json()['job_id']}")).json()
    assert job["status"] == "succeeded", job
    (site,) = (await client.get("/sites")).json()
    assert site["license"] == "CC BY 4.0"
    assert site["timezone"] == "Asia/Karachi"
    (sensor,) = (await client.get("/sensors")).json()
    assert sensor["is_reference"]
    assert job["result"]["readings"] == pytest.approx(HOURS, abs=1)

    # The hourly update asks for two days. That is too little to judge the jump in it again, so
    # what was known about it has to stay.
    from veridair_api.worker import refresh_openaq, shutdown, startup

    db = await asyncpg.connect(database.replace("+asyncpg", ""))
    flag = "SELECT quality_flag FROM readings WHERE sensor_id = $1 AND ts = $2"
    ctx: dict[str, Any] = {}
    await startup(ctx)
    try:
        for _ in range(2):
            assert await db.fetchval(flag, sensor["id"], JUMP) == ingest.Flag.OUTLIER
            await refresh_openaq(ctx)
    finally:
        await shutdown(ctx)
        await db.close()
    (site,) = (await client.get("/sites")).json()
    assert site["attribution"] == "Example City, Example Agency, via OpenAQ"
