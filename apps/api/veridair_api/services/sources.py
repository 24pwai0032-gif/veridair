"""Outside data: OpenAQ v3 for readings, Open-Meteo for weather."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any, Final

import httpx
import pandas as pd

OPENAQ: Final = "https://api.openaq.org/v3"
OPEN_METEO: Final = "https://api.open-meteo.com/v1/forecast"
PAGE_SIZE: Final = 1000
POLLUTANTS: Final = {"pm25", "no2", "co", "o3"}
UNITS: Final = {"µg/m³": "ug/m3", "ug/m3": "ug/m3", "mg/m³": "mg/m3", "ppb": "ppb", "ppm": "ppm"}


class SourceError(Exception):
    """An outside service failed, with a message written for the user."""


class OpenAQ:
    """Free tier: 60 requests a minute and 2,000 an hour."""

    def __init__(self, api_key: str, client: httpx.AsyncClient) -> None:
        if not api_key:
            raise SourceError("OpenAQ needs an API key. Set OPENAQ_API_KEY on the server.")
        self._client, self._headers = client, {"X-API-Key": api_key}

    async def _get(self, path: str, **params: Any) -> dict[str, Any]:
        for attempt in range(4):
            try:
                response = await self._client.get(
                    f"{OPENAQ}{path}", params=params, headers=self._headers, timeout=30
                )
            except httpx.HTTPError as error:
                if attempt == 3:
                    raise SourceError("OpenAQ didn't respond. Try again later.") from error
                await asyncio.sleep(2**attempt)
                continue
            if response.status_code == 429 or response.status_code >= 500:
                reset = response.headers.get("x-ratelimit-reset", "")
                wait = int(reset) if reset.isdigit() else 5 * 2**attempt
                await asyncio.sleep(min(wait, 60) + 1)
                continue
            if response.status_code in (401, 403):
                raise SourceError("OpenAQ rejected the API key")
            if response.status_code == 404:
                raise SourceError("OpenAQ has no such location")
            response.raise_for_status()
            return dict(response.json())
        raise SourceError("OpenAQ is busy. Try again in a few minutes.")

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
