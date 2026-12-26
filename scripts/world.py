"""Pack what the world page needs (ADR-014): cities, the globe's picture, category bands, and how
far each kind of evidence is from official monitors.

    uv run python scripts/world.py cities
    uv run --with pillow python scripts/world.py globe
    uv run python scripts/world.py bands       # with --check, only compares
    uv run python scripts/world.py study       # a year of data for data/world, or what is missing
    uv run python scripts/world.py evidence    # learns from that data

Cities: GeoNames (CC BY 4.0), checked against Natural Earth (public domain).
Globe: coastlines from Natural Earth, heights from Mapterhorn.
Study: a year of daily averages from AirGradient's open map (CC BY-SA 4.0), and the CAMS air model
through Open-Meteo (CC BY 4.0). It takes most of an hour, and most of the air model's free requests
for a day.
"""

from __future__ import annotations

import io
import json
import math
import random
import re
import sys
import time
import unicodedata
import zipfile
from collections import defaultdict
from collections.abc import Callable, Iterable
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import date, timedelta
from functools import partial
from pathlib import Path
from typing import Any, Final
from unicodedata import category

import httpx
import numpy as np
import pandas as pd

from veridair_ml.evidence import KINDS, MOST, Evidence, fit_evidence, judge, region_of
from veridair_ml.standards import load_standard

ROOT: Final = Path(__file__).resolve().parents[1]
WEB: Final = ROOT / "apps" / "web"
PACKED: Final = WEB / "lib" / "world"
GEONAMES: Final = "https://download.geonames.org/export/dump/{}"
NATURAL_EARTH: Final = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/{}.geojson"
)
HEIGHTS: Final = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"

type Row = list[Any]
type Entry = dict[str, Any]


def get(url: str) -> bytes:
    return httpx.get(url, timeout=120, follow_redirects=True).raise_for_status().content


def write(path: Path, rows: Any) -> None:
    """One entry a line, so that a change shows up in a diff as what it is."""
    if isinstance(rows, list):
        body = ",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows)
        text = f"[\n{body}\n]\n"
    else:
        text = json.dumps(rows, ensure_ascii=False, indent=2) + "\n"
    path.write_text(text, encoding="utf-8", newline="\n")
    print(f"{path.relative_to(ROOT)}: {path.stat().st_size / 1024:.0f} KB")


# --- Cities ---

CITY: Final = 200_000  # people, in Natural Earth's count of the whole built-up area
MILLION: Final = 1_000_000
PARTS_OF_CITIES: Final = {"PPLX", "PPLH", "PPLQ", "PPLW"}  # districts, and places nobody lives in


def plain(name: str | None) -> str:
    letters = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z]", "", letters.lower())


def in_other_letters(names: str) -> str:
    """What a city is called in other alphabets than ours, the way lib/world/places.ts compares."""
    found: set[str] = set()
    for name in names.split(","):
        bare = "".join(c for c in unicodedata.normalize("NFKD", name) if category(c)[0] != "M")
        words = "".join(c if category(c)[0] in "LN" else " " for c in bare.lower()).split()
        if any(category(c) in {"Ll", "Lo"} and "LATIN" not in unicodedata.name(c) for c in bare):
            found.add(" ".join(words))
    # The search goes by the start of a name, so a longer one also stands for a shorter one.
    return " ".join(sorted(a for a in found if not any(b.startswith(a) for b in found - {a})))


def km_between(a: tuple[float, float], b: tuple[float, float]) -> float:
    wide = (b[1] - a[1]) * 111.32 * math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot(wide, (b[0] - a[0]) * 110.9)


def cities() -> None:
    """The world's cities by size: GeoNames number, name, country, latitude, longitude, and 1 when
    more than a million people live there. Their names in other alphabets go into another file.

    GeoNames gives some places the people of their whole district, and Natural Earth counts suburbs.
    So a city is only in the list when Natural Earth knows it, and big only when both say so.
    """
    archive = zipfile.ZipFile(io.BytesIO(get(GEONAMES.format("cities15000.zip"))))
    lines = archive.read("cities15000.txt").decode().splitlines()
    around: dict[tuple[int, int], list[list[str]]] = defaultdict(list)
    for fields in (line.split("\t") for line in lines):
        if fields[7] not in PARTS_OF_CITIES:
            around[round(float(fields[4])), round(float(fields[5]))].append(fields)
    known = json.loads(get(NATURAL_EARTH.format("ne_10m_populated_places_simple")))["features"]
    places = sorted((f["properties"] for f in known), key=lambda p: -p["pop_max"])

    packed: dict[str, Row] = {}
    called: dict[str, str] = {}
    missed = []
    for place in places:
        if place["pop_max"] < CITY:
            break
        lat, lon = place["latitude"], place["longitude"]
        near = [
            (km_between((lat, lon), (float(f[4]), float(f[5]))), f)
            for i in (-1, 0, 1)
            for j in (-1, 0, 1)
            for f in around[round(lat) + i, round(lon) + j]
        ]
        names = {plain(place[key]) for key in ("name", "nameascii", "namealt", "namepar")} - {""}
        same = [n for n in near if n[0] < 45 and names & {plain(n[1][1]), plain(n[1][2])}]
        also = [n for n in near if n[0] < 45 and names & set(map(plain, n[1][3].split(",")))]
        beside = [n for n in near if n[0] < 8 and int(n[1][14]) > 60_000]
        pool = same or also or beside
        if not pool:
            missed.append(place["name"])
            continue
        _, best = max(pool, key=lambda n: (int(n[1][14]), -n[0]))
        big = min(place["pop_max"], int(best[14])) >= MILLION
        at = [round(float(value), 3) for value in best[4:6]]
        packed.setdefault(best[0], [int(best[0]), best[1], best[8], *at, int(big)])
        called.setdefault(best[0], in_other_letters(best[3]))
    write(PACKED / "cities.json", list(packed.values()))
    write(PACKED / "names.json", list(called.values()))
    # Browsers don't agree on what a country is called, so the names are packed too.
    table = get(GEONAMES.format("countryInfo.txt")).decode().splitlines()
    countries = [line.split("\t") for line in table if line and not line.startswith("#")]
    write(PACKED / "countries.json", {fields[0]: fields[4] for fields in countries})
    big_ones = sum(row[5] for row in packed.values())
    print(f"{len(packed)} cities, {big_ones} with over a million people; not matched: {missed}")


# --- The globe's picture ---

WIDE: Final = 2048
ZOOM: Final = 2
SIDE: Final = 512  # pixels of a tile


def globe() -> None:
    """The land as one grey picture: black is water, and land gets lighter towards the light."""
    from PIL import Image, ImageDraw, ImageFilter

    n = 2**ZOOM
    tiles = [(x, y) for y in range(n) for x in range(n)]
    with ThreadPoolExecutor(6) as pool:
        bodies = list(pool.map(lambda t: get(HEIGHTS.format(z=ZOOM, x=t[0], y=t[1])), tiles))
    whole = np.zeros((n * SIDE, n * SIDE))
    for (x, y), body in zip(tiles, bodies, strict=True):
        r, g, b = np.moveaxis(np.asarray(Image.open(io.BytesIO(body)).convert("RGB"), float), 2, 0)
        there = slice(y * SIDE, (y + 1) * SIDE), slice(x * SIDE, (x + 1) * SIDE)
        whole[there] = r * 256 + g + b / 256 - 32768

    high = WIDE // 2
    lat = np.radians(90 - (np.arange(high) + 0.5) / high * 180)
    row = (1 - np.arcsinh(np.tan(lat)) / math.pi) / 2 * n * SIDE - 0.5
    row = np.clip(row, 0, n * SIDE - 1.001)
    upper, share = row.astype(int), (row % 1)[:, None]
    metres = np.maximum(whole[upper] * (1 - share) + whole[upper + 1] * share, 0)
    # The tiles end at 85 degrees. From there on the ice of the South Pole gets flat.
    south_pole = lat < math.radians(-84)
    rim = metres[south_pole][0]
    flat = np.clip((-84 - np.degrees(lat[south_pole])) / 3, 0, 1)[:, None]
    metres[south_pole] = rim * (1 - flat) + rim.mean() * flat

    big = 4
    mask = Image.new("L", (WIDE * big, high * big))
    draw = ImageDraw.Draw(mask)
    for layer, ink in (("ne_50m_land", 255), ("ne_50m_lakes", 0)):
        for feature in json.loads(get(NATURAL_EARTH.format(layer)))["features"]:
            shape = feature["geometry"]
            several = shape["type"] == "MultiPolygon"
            for rings in shape["coordinates"] if several else [shape["coordinates"]]:
                for i, ring in enumerate(rings):
                    spots = np.array(ring)[:, :2] * [1, -1] + [180, 90]
                    points = [tuple(p) for p in spots / 180 * high * big]
                    draw.polygon(points, fill=ink if i == 0 else 255 - ink)
    land = np.asarray(mask.resize((WIDE, high), Image.Resampling.LANCZOS), float) / 255

    # Light from the north-west, as on maps. A degree gets narrower towards the poles.
    step = 40_075_000 / WIDE
    east = np.gradient(np.pad(metres, ((0, 0), (1, 1)), "wrap"), axis=1)[:, 1:-1]
    east = east / (step * np.maximum(np.cos(lat), 0.15))[:, None]
    south = np.gradient(metres, axis=0) / step
    slope = 28.0
    normal = np.stack([-east * slope, south * slope, np.ones_like(metres)])
    normal /= np.linalg.norm(normal, axis=0)
    lit = np.clip((normal * np.array([-0.55, 0.55, 0.63])[:, None, None]).sum(0), 0, 1)
    tone = 0.34 + 0.52 * lit + 0.14 * np.clip(metres / 4500, 0, 1)
    grey = Image.fromarray((np.clip(land * tone, 0, 1) * 255).astype(np.uint8))
    grey = grey.filter(ImageFilter.UnsharpMask(1, 40))
    target = WEB / "components" / "world" / "land" / "globe.webp"
    grey.save(target, quality=72, method=6)
    print(f"{target.relative_to(ROOT)}: {target.stat().st_size / 1024:.0f} KB")


# --- Category bands ---


def bands(check: bool = False) -> None:
    """The categories and limits for PM2.5, from the official standards in veridair_ml."""
    index, guideline = load_standard("us_epa_2024"), load_standard("who_aqg_2021")
    rule = index.pollutants["pm25"]
    categories = {c.code: c for c in index.categories}
    limit = next(g.limit for g in guideline.guidelines["pm25"] if g.averaging == rule.averaging)
    packed = {
        "name": index.name,
        "source_url": str(index.source_url),
        "decimals": rule.decimals,
        "bands": [
            {
                "from": low,
                "code": code,
                "label": categories[code].label,
                "color": categories[code].color,
            }
            for low, _, _, _, code in rule.breakpoints
        ],
        "who": {"name": guideline.name, "source_url": str(guideline.source_url), "limit": limit},
    }
    target = PACKED / "bands.json"
    if check:
        if json.loads(target.read_text("utf-8")) != packed:
            raise SystemExit(f"{target.name} is out of date. Run: python scripts/world.py bands")
        print(f"{target.name} agrees with the standards")
    else:
        write(target, packed)


# --- Evidence: how far sensors and the air model are from official monitors ---

STUDY: Final = ROOT / "data" / "world"  # not in git
MAP: Final = "https://map-data.airgradient.com/map/api/v1"
AIR_MODEL: Final = "https://air-quality-api.open-meteo.com/v1/air-quality"
START, END = date(2025, 12, 20), date(2026, 12, 24)
#: The air model's free service counts every place and fortnight, so it is asked for only these.
FORTNIGHTS: Final = ("01-08", "03-10", "05-10", "07-10", "09-10", "12-10")
AROUND_KM: Final = 25
FEWEST_DAYS: Final = 45


def ask(url: str, **params: Any) -> Any:
    """Read JSON, patiently. None when the service doesn't know the place."""
    for attempt in range(7):
        try:
            answer = httpx.get(url, params=params, timeout=120)
            if answer.status_code in (200, 400, 404):
                return answer.json() if answer.status_code == 200 else None
        except httpx.HTTPError:
            pass
        time.sleep(min(3 * 2**attempt, 60))
    raise SystemExit(f"{url} keeps refusing")


def kept(name: str) -> dict[int, Entry]:
    """Each place's days, from a file of data/world."""
    path = STUDY / name
    lines = path.read_text("utf-8").splitlines() if path.exists() else []
    return {row["id"]: row["days"] for row in map(json.loads, lines)}


def fetch(name: str, wanted: Iterable[int], get_days: Callable[[int], Entry | None]) -> None:
    """Add what is missing to a file of data/world, four places at a time."""
    known = kept(name)
    missing = [i for i in dict.fromkeys(wanted) if i not in known]
    print(f"{name}: {len(missing)} places to fetch", flush=True)
    with (STUDY / name).open("a", encoding="utf-8") as file, ThreadPoolExecutor(4) as pool:
        for i, days in zip(missing, pool.map(get_days, missing), strict=True):
            file.write(json.dumps({"id": i, "days": days or {}}) + "\n")


def daily(place: int) -> Any:
    """A place's average for every day of the study."""
    answer = ask(
        f"{MAP}/locations/{place}/measures/history",
        measure="pm25",
        start=f"{START}T00:00:00Z",
        end=f"{END + timedelta(days=1)}T00:00:00Z",
        bucketSize="1d",
    )
    return answer and {row["timebucket"][:10]: row["value"] for row in answer["data"]}


def choose() -> list[Entry]:
    """Official monitors from everywhere, and what else measures around them.

    There are at most 14 for each square of 5 degrees, so that Europe and North America don't
    outweigh the rest, but 60 from Turkey to India. Those with low-cost sensors around them come
    first.
    """
    live = ask(f"{MAP}/measurements/current/area", measure="pm25", zoom=12, **WORLD)["data"]
    official = ask(f"{MAP}/locations", sensorTypes="Reference", pagesize=20_000)["data"]
    sensors, monitors, squares = defaultdict(list), defaultdict(list), defaultdict(list)
    for row in live:
        if row["sensorType"] != "Reference":
            sensors[round(row["latitude"]), round(row["longitude"])].append(row)
    for row in official:
        monitors[round(row["latitude"]), round(row["longitude"])].append(row)
        squares[row["latitude"] // 5, row["longitude"] // 5].append(row)

    def around(place: Entry, rows: dict[tuple[int, int], list[Entry]], least: float) -> list[Entry]:
        here = place["latitude"], place["longitude"]
        near = [
            (km_between(here, (row["latitude"], row["longitude"])), row)
            for i in (-1, 0, 1)
            for j in (-1, 0, 1)
            for row in rows[round(here[0]) + i, round(here[1]) + j]
        ]
        return [row for km, row in sorted(near, key=lambda n: n[0]) if least <= km <= AROUND_KM]

    chosen = []
    pick = random.Random(7)
    for (south, west), square in squares.items():
        pick.shuffle(square)
        square.sort(key=lambda row: not around(row, sensors, 0))
        dense = 1 <= south < 11 and 7 <= west < 20
        chosen += square[: 60 if dense else 14]
    fetch("days.jsonl", (row["locationId"] for row in chosen), daily)
    series = kept("days.jsonl")
    return [
        {
            "id": row["locationId"],
            "name": row["locationName"],
            "lat": row["latitude"],
            "lon": row["longitude"],
            "sensors": [
                {"id": near["locationId"], "source": near["dataSource"]}
                for near in around(row, sensors, 0)[:6]
            ],
            "monitors": [
                near["locationId"]
                for near in around(row, monitors, 0.2)
                if len(series.get(near["locationId"], {})) >= FEWEST_DAYS
            ][:3],
        }
        for row in chosen
        if len(series[row["locationId"]]) >= FEWEST_DAYS
    ]


WORLD: Final = {"xmin": -180, "xmax": 180, "ymin": -90, "ymax": 90}


def modelled(places: dict[int, Entry], place: int) -> Entry:
    """The air model's daily averages at a monitor, for the fortnights of the study."""
    days: dict[str, list[float | None]] = defaultdict(list)
    for month in FORTNIGHTS:
        first = date.fromisoformat(f"{END.year}-{month}")
        hours = ask(
            AIR_MODEL,
            latitude=places[place]["lat"],
            longitude=places[place]["lon"],
            hourly="pm2_5",
            start_date=first,
            end_date=min(first + timedelta(days=13), END - timedelta(days=1)),
        )["hourly"]
        time.sleep(0.5)  # 600 requests a minute are free
        for hour, value in zip(hours["time"], hours["pm2_5"], strict=True):
            days[hour[:10]].append(value)
    return {
        day: round(sum(values) / len(values), 2)  # type: ignore[arg-type]
        for day, values in days.items()
        if None not in values
    }


def study() -> None:
    """Fetch the year of data that the evidence is learned from. It goes on where it stopped."""
    STUDY.mkdir(parents=True, exist_ok=True)
    listed = STUDY / "places.json"
    if not listed.exists():
        write(listed, choose())
    places = {place["id"]: place for place in json.loads(listed.read_text("utf-8"))}
    around = [
        i for p in places.values() for i in (*(s["id"] for s in p["sensors"]), *p["monitors"])
    ]
    fetch("days.jsonl", (*places, *around), daily)
    fetch("model.jsonl", places, partial(modelled, places))


def studied() -> pd.DataFrame:
    """Every day at every official monitor, with what the evidence around it said that day."""
    places = json.loads((STUDY / "places.json").read_text("utf-8"))
    series, model = kept("days.jsonl"), kept("model.jsonl")

    def on(day: str, ids: Iterable[int], least: float) -> list[tuple[int, float]]:
        found = ((i, series[i].get(day)) for i in ids)
        return [(i, float(v)) for i, v in found if v is not None and least <= float(v) < MOST]

    rows = []
    for place in places:
        source = {s["id"]: s["source"] for s in place["sensors"]}
        for day, official in series[place["id"]].items():
            if official is None or not 0 < float(official) < MOST:
                continue
            sensors, monitors = on(day, source, 0), on(day, place["monitors"], 0.001)
            community = [source[i] == "SensorCommunity" for i, _ in sensors]
            rows.append(
                {
                    "monitor": place["id"],
                    "city": f"{place['lat'] // 1:.0f},{place['lon'] // 1:.0f}",
                    "region": region_of(place["lat"], place["lon"]),
                    "official": float(official),
                    "sensors": np.median([v for _, v in sensors]) if sensors else np.nan,
                    "count": len(sensors),
                    "sensor_community": np.mean(community) if sensors else np.nan,
                    "monitors": np.median([v for _, v in monitors]) if monitors else np.nan,
                    "model": model.get(place["id"], {}).get(day, np.nan),
                }
            )
    table = pd.DataFrame(rows)
    return table.dropna(subset=["sensors", "monitors", "model"], how="all").reset_index(drop=True)


#: Places and evidence for which the web app must get the same results as this script.
EXAMPLES: Final = (
    (34.01, 71.58),  # Peshawar
    (52.52, 13.41),  # Berlin
    (34.05, -118.24),  # Los Angeles
    (-1.28, 36.82),  # Nairobi
    (13.75, 100.5),  # Bangkok
    (-33.46, -70.65),  # Santiago
    (-33.87, 151.21),  # Sydney
    (35.69, 139.69),  # Tokyo
)


def evidence() -> None:
    """Learn how far each kind of evidence is from official monitors, and pack the formulas."""
    table = studied()
    with ProcessPoolExecutor(len(KINDS)) as pool:
        formulas = dict(zip(KINDS, pool.map(partial(fit_evidence, table), KINDS), strict=True))
    found = Evidence(
        start=START,
        end=END,
        monitors=table["monitor"].nunique(),
        days=len(table),
        formulas=formulas,
    )
    write(PACKED / "evidence.json", found.model_dump(mode="json"))
    cases = []
    for lat, lon in EXAMPLES:
        for level, community, count in ((4.0, 0.0, 1), (22.5, 0.5, 4), (480.0, 1.0, 6)):
            row = {"monitors": level, "sensors": level * 1.4, "model": level * 0.8 + 3}
            row |= {"sensor_community": community, "count": count}
            cases += [
                {
                    "kind": kind,
                    "lat": lat,
                    "lon": lon,
                    **row,
                    "result": judge(found, kind, lat, lon, row),
                }
                for kind in KINDS
            ]
    write(PACKED / "evidence.cases.json", cases)
    for kind, formula in formulas.items():
        print(f"\n{kind}")
        print(pd.DataFrame({k: v.model_dump() for k, v in formula.tested.items()}).T.to_string())


TASKS: Final[dict[str, Callable[[], None]]] = {
    "cities": cities,
    "globe": globe,
    "bands": partial(bands, check="--check" in sys.argv),
    "study": study,
    "evidence": evidence,
}

if __name__ == "__main__":
    for name in sys.argv[1:]:
        if name != "--check":
            TASKS[name]()
