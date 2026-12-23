"""Outside data: OpenAQ and AirGradient for readings, Open-Meteo for weather and place names."""

from __future__ import annotations

import asyncio
import math
from collections.abc import AsyncIterator, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Final, Literal

import httpx
import pandas as pd

OPENAQ: Final = "https://api.openaq.org/v3"
AIRGRADIENT: Final = "https://map-data.airgradient.com/map/api/v1"
OPEN_METEO: Final = "https://api.open-meteo.com/v1/forecast"
PLACES: Final = "https://geocoding-api.open-meteo.com/v1/search"
PAGE_SIZE: Final = 1000
POLLUTANTS: Final = {"pm25", "no2", "co", "o3"}
UNITS: Final = {"µg/m³": "ug/m3", "ug/m3": "ug/m3", "mg/m³": "mg/m3", "ppb": "ppb", "ppm": "ppm"}


class SourceError(Exception):
    """An outside service failed, with a message written for the user."""


class PlaceNotFoundError(SourceError):
    pass


async def _get(
    client: httpx.AsyncClient,
    service: str,
    url: str,
    params: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
) -> Any:
    """Read JSON, waiting and asking again when the service is busy or drops the connection."""
    for attempt in range(4):
        try:
            response = await client.get(url, params=params, headers=headers, timeout=60)
        except httpx.HTTPError as error:
            if attempt == 3:
                raise SourceError(f"{service} didn't respond. Try again later.") from error
            await asyncio.sleep(2**attempt)
            continue
        if response.status_code == 429 or response.status_code >= 500:
            reset = response.headers.get("x-ratelimit-reset", "")
            wait = int(reset) if reset.isdigit() else 5 * 2**attempt
            await asyncio.sleep(min(wait, 60) + 1)
            continue
        if headers and response.status_code in (401, 403):
            raise SourceError(f"{service} rejected the API key")
        if response.status_code == 404:
            raise SourceError(f"{service} has no such location")
        if response.is_error:
            raise SourceError(f"{service} refused the request")
        try:
            return response.json()
        except ValueError as error:
            raise SourceError(f"{service} sent an answer we can't read") from error
    raise SourceError(f"{service} is busy. Try again in a few minutes.")


class OpenAQ:
    """Free tier: 60 requests a minute and 2,000 an hour."""

    def __init__(self, api_key: str, client: httpx.AsyncClient) -> None:
        if not api_key:
            raise SourceError("OpenAQ needs an API key. Set OPENAQ_API_KEY on the server.")
        self._client, self._headers = client, {"X-API-Key": api_key}

    async def _get(self, path: str, **params: Any) -> dict[str, Any]:
        return dict(await _get(self._client, "OpenAQ", OPENAQ + path, params, self._headers))

    async def location(self, location_id: int) -> dict[str, Any]:
        results = (await self._get(f"/locations/{location_id}"))["results"]
        if not results:
            raise SourceError(f"OpenAQ has no location {location_id}")
        return dict(results[0])

    async def hours(
        self, sensor_id: int, start: datetime, end: datetime
    ) -> AsyncIterator[tuple[datetime, float | None]]:
        page = 1
        while True:
            body = await self._get(
                f"/sensors/{sensor_id}/hours",
                datetime_from=start.isoformat(),
                datetime_to=end.isoformat(),
                limit=PAGE_SIZE,
                page=page,
            )
            for row in body["results"]:
                yield datetime.fromisoformat(row["period"]["datetimeFrom"]["utc"]), row["value"]
            if len(body["results"]) < PAGE_SIZE:
                return
            page += 1


def distance_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Between two (latitude, longitude) points."""
    lat_a, lon_a, lat_b, lon_b = map(math.radians, (*a, *b))
    h = (
        math.sin((lat_b - lat_a) / 2) ** 2
        + math.cos(lat_a) * math.cos(lat_b) * math.sin((lon_b - lon_a) / 2) ** 2
    )
    return 2 * 6371 * math.asin(math.sqrt(h))


@dataclass(frozen=True)
class Place:
    name: str
    lat: float
    lon: float
    timezone: str


async def find_place(client: httpx.AsyncClient, name: str) -> Place:
    params = {"name": name, "count": 1, "language": "en", "format": "json"}
    found = (await _get(client, "The place search", PLACES, params)).get("results")
    if not found:
        raise PlaceNotFoundError(f"No place called “{name}” was found")
    best = found[0]
    parts = dict.fromkeys(best.get(k) for k in ("name", "admin1", "country"))
    return Place(
        ", ".join(p for p in parts if p),
        best["latitude"],
        best["longitude"],
        best.get("timezone") or "UTC",
    )


Bucket = Literal["15m", "1h"]
Measure = Literal["pm25", "atmp", "rhum"]


class AirGradient:
    """AirGradient's open map: its own sensors, and stations from OpenAQ and Sensor.Community.

    It needs no key and states no rate limit, so requests go out four at a time and ask only for
    what is new. PM2.5 from AirGradient's own sensors arrives corrected with US EPA's formula.
    """

    REFERENCE: Final = "Reference"

    def __init__(self, client: httpx.AsyncClient) -> None:
        self._client, self._turn = client, asyncio.Semaphore(4)

    async def _get(self, path: str, **params: Any) -> Any:
        async with self._turn:
            return await _get(self._client, "AirGradient", AIRGRADIENT + path, params)

    async def near(self, lat: float, lon: float, radius_km: float) -> list[dict[str, Any]]:
        """Places with a PM2.5 reading in the last day, nearest first, with ``distance_km``."""
        tall = radius_km / 111.2
        wide = tall / max(math.cos(math.radians(lat)), 0.01)
        body = await self._get(
            "/measurements/current/area",
            measure="pm25",
            xmin=round(lon - wide, 4),
            xmax=round(lon + wide, 4),
            ymin=round(lat - tall, 4),
            ymax=round(lat + tall, 4),
            zoom=12,
        )
        since = datetime.now(UTC) - timedelta(days=1)
        found = [
            item | {"distance_km": distance_km((lat, lon), (item["latitude"], item["longitude"]))}
            for item in body["data"]
            if item.get("pm25") is not None and datetime.fromisoformat(item["measuredAt"]) > since
        ]
        found = [item for item in found if item["distance_km"] <= radius_km]
        return sorted(found, key=lambda item: item["distance_km"])

    async def location(self, location_id: int) -> dict[str, Any]:
        return dict(await self._get(f"/locations/{location_id}"))

    async def history(
        self, location_id: int, measure: Measure, start: datetime, end: datetime, bucket: Bucket
    ) -> pd.Series:
        """Averages per bucket, named by when the bucket starts. The newest may still be filling."""
        body = await self._get(
            f"/locations/{location_id}/measures/history",
            measure=measure,
            start=start.strftime("%Y-%m-%dT%H:%M:%SZ"),
            end=end.strftime("%Y-%m-%dT%H:%M:%SZ"),
            bucketSize=bucket,
        )
        rows = body["data"]
        index = pd.to_datetime([row["timebucket"] for row in rows], utc=True)
        # Some measures arrive as text.
        values = pd.to_numeric(pd.Series([row["value"] for row in rows], index, dtype=object))
        series = values.astype(float).sort_index()
        return series[~series.index.duplicated(keep="last")]


def each_once(texts: Iterable[str | None]) -> list[str]:
    """Single licences or credits. A site has several, with "; " between them, when its readings
    come from more than one owner."""
    return list(dict.fromkeys(part for text in texts if text for part in text.split("; ")))


def credit_of(location: dict[str, Any]) -> tuple[str | None, str]:
    """Licence and credit of a place on AirGradient's map, which ask to be shown with the data."""
    licence = ", ".join(location.get("licenses") or []) or None
    chain = [location.get("ownerName"), location.get("provider"), location.get("dataSource")]
    source, *via = dict.fromkeys([*(c for c in chain if c), "AirGradient"])
    return licence, f"{source}, via {' and '.join(via)}" if via else source


def licence_of(location: dict[str, Any]) -> tuple[str | None, str | None]:
    """Licence names and attribution. OpenAQ requires both to be shown with the data."""
    licences = location.get("licenses") or []
    names = ", ".join(dict.fromkeys(item["name"] for item in licences if item.get("name")))
    credits = [(item.get("attribution") or {}).get("name") for item in licences]
    provider = (location.get("provider") or {}).get("name")
    people = ", ".join(dict.fromkeys(c for c in [*credits, provider] if c))
    return names or None, f"{people}, via OpenAQ" if people else "OpenAQ"


async def weather(
    client: httpx.AsyncClient, lat: float, lon: float, start: datetime
) -> pd.DataFrame | None:
    """Hourly temperature and humidity. Readings are still useful without it, so failure is fine."""
    days = min((datetime.now(UTC) - start) // timedelta(days=1) + 1, 92)
    try:
        response = await client.get(
            OPEN_METEO,
            params={
                "latitude": round(lat, 3),
                "longitude": round(lon, 3),
                "hourly": "temperature_2m,relative_humidity_2m",
                "past_days": days,
                "forecast_days": 1,
                "timezone": "UTC",
            },
            timeout=30,
        )
        response.raise_for_status()
        hourly = response.json()["hourly"]
    except (httpx.HTTPError, KeyError, ValueError):
        return None
    index = pd.to_datetime(hourly["time"], utc=True)
    return pd.DataFrame(
        {"temp_c": hourly["temperature_2m"], "rh_pct": hourly["relative_humidity_2m"]},
        index=index,
        dtype=float,
    )
