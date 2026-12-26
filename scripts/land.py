"""Pack the real hills, water and streets around a network into one small file for the 3D valley.

Run it again to refresh a place, or after adding one to PLACES:

    uv run --with pillow python scripts/land.py

Heights: Terrain Tiles on AWS Open Data (USGS SRTM, 3DEP and GMTED2010, NOAA ETOPO1).
Water and streets: OpenStreetMap contributors, from OpenFreeMap. The web app shows both credits.
"""

from __future__ import annotations

import gzip
import io
import json
import math
import struct
from collections.abc import Callable, Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from itertools import pairwise
from pathlib import Path

import httpx
import numpy as np
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[1] / "apps" / "web" / "components" / "world" / "land"
HEIGHTS = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
STREETS = "https://tiles.openfreemap.org/planet"
PLACES = {"peshawar": (34.006, 71.495), "hampton": (37.03, -76.38)}

HALF = 38.0  # km from the middle to each edge
CORE = 11.0  # km around the middle where every street is kept
SIZE = 560  # heights along each side
WET = 1120  # water cells along each side
STEP = 2.0  # m between two stored heights
GRID = 16_384  # street coordinates along each side
CLASSES = {"motorway": 0, "trunk": 0, "primary": 1, "secondary": 2, "tertiary": 3, "minor": 4}

Point = tuple[float, float]
Road = tuple[int, list[Point]]  # its class, and where it goes


def tile_at(lat: float, lon: float, z: int) -> Point:
    n = 2**z
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n


class Square:
    """A square of land, seen flat: x runs east and y runs south, both from 0 to 1."""

    def __init__(self, lat: float, lon: float) -> None:
        self.wide = HALF / (111.32 * math.cos(math.radians(lat)))
        self.high = HALF / 110.9
        self.lat, self.lon = lat, lon

    def place(self, lat: float, lon: float) -> Point:
        return (
            (lon - self.lon) / self.wide / 2 + 0.5,
            (self.lat - lat) / self.high / 2 + 0.5,
        )

    def tiles(self, z: int, reach: float) -> list[tuple[int, int]]:
        share = reach / HALF
        x0, y0 = tile_at(self.lat + self.high * share, self.lon - self.wide * share, z)
        x1, y1 = tile_at(self.lat - self.high * share, self.lon + self.wide * share, z)
        return [(x, y) for x in range(int(x0), int(x1) + 1) for y in range(int(y0), int(y1) + 1)]


def fetch(client: httpx.Client, urls: Iterable[str]) -> list[bytes]:
    def get(url: str) -> bytes:
        return client.get(url).raise_for_status().content

    with ThreadPoolExecutor(6) as pool:
        return list(pool.map(get, urls))


def heights(client: httpx.Client, square: Square, z: int = 10) -> np.ndarray:
    tiles = square.tiles(z, HALF)
    x0, y0 = min(x for x, _ in tiles), min(y for _, y in tiles)
    x1, y1 = max(x for x, _ in tiles), max(y for _, y in tiles)
    whole = np.zeros(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256))
    bodies = fetch(client, (HEIGHTS.format(z=z, x=x, y=y) for x, y in tiles))
    for (x, y), body in zip(tiles, bodies, strict=True):
        red, green, blue = np.moveaxis(
            np.asarray(Image.open(io.BytesIO(body)).convert("RGB")).astype(float), 2, 0
        )
        top, left = (y - y0) * 256, (x - x0) * 256
        whole[top : top + 256, left : left + 256] = red * 256 + green + blue / 256 - 32768
    # Single wrong cells stand out by hundreds of metres. The median of nine removes them.
    near = np.stack([np.roll(whole, (i, j), (0, 1)) for i in (-1, 0, 1) for j in (-1, 0, 1)])
    middle = np.median(near, axis=0)
    whole = np.where(np.abs(whole - middle) > 120, middle, whole)

    share = np.linspace(-1, 1, SIZE)
    column = [tile_at(square.lat, square.lon + s * square.wide, z)[0] for s in share]
    row = [tile_at(square.lat - s * square.high, square.lon, z)[1] for s in share]
    px, py = (np.array(column) - x0) * 256 - 0.5, (np.array(row) - y0) * 256 - 0.5
    ix = np.clip(px.astype(int), 0, whole.shape[1] - 2)
    iy = np.clip(py.astype(int), 0, whole.shape[0] - 2)
    fx, fy = (px - ix)[None], (py - iy)[:, None]
    upper = whole[iy][:, ix] * (1 - fx) + whole[iy][:, ix + 1] * fx
    lower = whole[iy + 1][:, ix] * (1 - fx) + whole[iy + 1][:, ix + 1] * fx
    return np.asarray(upper * (1 - fy) + lower * fy)


# --- Vector tiles, read with the standard library ---


def varint(data: bytes, at: int) -> tuple[int, int]:
    value = shift = 0
    while True:
        byte = data[at]
        at += 1
        value |= (byte & 127) << shift
        shift += 7
        if byte < 128:
            return value, at


def fields(data: bytes) -> Iterator[tuple[int, bytes | int]]:
    at = 0
    while at < len(data):
        key, at = varint(data, at)
        kind = key & 7
        if kind == 0:
            number, at = varint(data, at)
            yield key >> 3, number
            continue
        size = {1: 8, 5: 4}.get(kind)
        if size is None:
            size, at = varint(data, at)
        yield key >> 3, data[at : at + size]
        at += size


def numbers(data: bytes) -> list[int]:
    found, at = [], 0
    while at < len(data):
        value, at = varint(data, at)
        found.append(value)
    return found


def shapes(tile: bytes, wanted: set[str]) -> Iterator[tuple[str, str, list[list[Point]]]]:
    """Layer, class and outlines of every feature, from 0 to 1 across the tile."""
    for _, layer in ((f, v) for f, v in fields(tile) if f == 3 and isinstance(v, bytes)):
        parts: dict[int, list[bytes]] = {}
        extent = 4096
        for f, v in fields(layer):
            if isinstance(v, bytes):
                parts.setdefault(f, []).append(v)
            elif f == 5:
                extent = v
        name = parts[1][0].decode()
        if name not in wanted:
            continue
        keys = [k.decode() for k in parts.get(3, [])]
        words = [next((v for f, v in fields(p) if f == 1), b"") for p in parts.get(4, [])]
        for feature in parts.get(2, []):
            read = {f: numbers(v) for f, v in fields(feature) if isinstance(v, bytes)}
            tags = read.get(2, [])
            kind = next(
                (
                    words[v]
                    for k, v in zip(tags[::2], tags[1::2], strict=True)
                    if keys[k] == "class"
                ),
                b"",
            )
            lines: list[list[Point]] = []
            x = y = at = 0
            code = read.get(4, [])
            while at < len(code):
                command, count = code[at] & 7, code[at] >> 3
                at += 1
                if command == 7:
                    lines[-1].append(lines[-1][0])
                    continue
                for _ in range(count):
                    x += (code[at] >> 1) ^ -(code[at] & 1)
                    y += (code[at + 1] >> 1) ^ -(code[at + 1] & 1)
                    at += 2
                    if command == 1:
                        lines.append([])
                    lines[-1].append((x / extent, y / extent))
            yield name, kind.decode() if isinstance(kind, bytes) else "", lines


def simpler(line: list[Point], error: float) -> list[Point]:
    """Drop points that lie within the allowed error of the line without them."""
    if len(line) < 3:
        return line
    (x0, y0), (x1, y1) = line[0], line[-1]
    length = math.hypot(x1 - x0, y1 - y0)

    def off(p: Point) -> float:
        if length < 1e-12:
            return math.hypot(p[0] - x0, p[1] - y0)
        return abs((x1 - x0) * (y0 - p[1]) - (x0 - p[0]) * (y1 - y0)) / length

    far = max(range(1, len(line) - 1), key=lambda i: off(line[i]))
    if off(line[far]) <= error:
        return [line[0], line[-1]]
    return simpler(line[: far + 1], error)[:-1] + simpler(line[far:], error)


def streets(
    client: httpx.Client, square: Square
) -> tuple[list[tuple[int, list[Point]]], np.ndarray]:
    template = client.get(STREETS).raise_for_status().json()["tiles"][0]
    water = Image.new("L", (WET, WET))
    draw = ImageDraw.Draw(water)
    roads: list[Road] = []
    near = CORE / HALF / 2

    def read(z: int, reach: float, keep: Callable[[Point], bool], error: float) -> None:
        tiles = square.tiles(z, reach)
        bodies = fetch(client, (template.format(z=z, x=x, y=y) for x, y in tiles))
        n = 2**z
        for (tx, ty), body in zip(tiles, bodies, strict=True):

            def flat(p: Point, tx: int = tx, ty: int = ty) -> Point:
                lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (ty + p[1]) / n))))
                return square.place(lat, (tx + p[0]) / n * 360 - 180)

            for layer, kind, lines in shapes(body, {"transportation", "water", "waterway"}):
                if layer == "water":
                    # Outer rings turn one way and holes the other, so drawing in order is enough.
                    for ring in lines:
                        outline = [(x * WET, y * WET) for x, y in map(flat, ring)]
                        area = sum(
                            a[0] * b[1] - b[0] * a[1]
                            for a, b in zip(outline, outline[1:] + outline[:1], strict=True)
                        )
                        if len(outline) > 2:
                            draw.polygon(outline, fill=255 if area > 0 else 0)
                elif layer == "waterway" and kind == "river":
                    for line in lines:
                        points = [(x * WET, y * WET) for x, y in map(flat, line)]
                        draw.line(points, fill=200, width=2)
                elif layer == "transportation" and kind in CLASSES:
                    for line in lines:
                        # Neighbouring tiles overlap a little, so each keeps only what is inside.
                        inside: list[Point] = []
                        for p in [*line, (-1.0, -1.0)]:
                            if 0 <= p[0] <= 1 and 0 <= p[1] <= 1 and keep(flat(p)):
                                inside.append(flat(p))
                                continue
                            if len(inside) > 1:
                                roads.append((CLASSES[kind], simpler(inside, error)))
                            inside = []

    def central(p: Point) -> bool:
        return math.hypot(p[0] - 0.5, p[1] - 0.5) < near

    read(10, HALF, lambda p: not central(p) and 0 <= p[0] <= 1 and 0 <= p[1] <= 1, 0.0008)
    read(13, CORE, central, 0.00016)
    return roads, np.asarray(water)


class Packer:
    def __init__(self) -> None:
        self.data = bytearray()

    def add(self, value: int) -> None:
        while value > 127:
            self.data.append(value & 127 | 128)
            value >>= 7
        self.data.append(value)

    def signed(self, value: int) -> None:
        self.add(value << 1 if value >= 0 else (-value << 1) - 1)


def pack(square: Square, ground: np.ndarray, water: np.ndarray, roads: list[Road]) -> bytes:
    """Whole numbers of seven bits a byte. Neighbours are alike, so only differences are stored."""
    lowest = float(np.floor(ground.min()))
    level = np.round((ground - lowest) / STEP).astype(int)
    out = Packer()
    left = np.pad(level, ((0, 0), (1, 0)))[:, :-1]
    above = np.pad(level, ((1, 0), (0, 0)))[:-1]
    corner = np.pad(level, ((1, 0), (1, 0)))[:-1, :-1]
    for value in (level - left - above + corner).ravel().tolist():
        out.signed(value)
    # Water as lengths of dry and wet cells, one after the other, starting dry.
    cells = (water > 100).ravel()
    turns = np.flatnonzero(np.diff(cells.astype(int))) + 1
    edges = [0, *turns.tolist(), cells.size]
    if cells[0]:
        out.add(0)
    for start, end in pairwise(edges):
        out.add(end - start)
    x = y = 0
    for kind, line in roads:
        out.add(kind)
        out.add(len(line))
        for px, py in line:
            nx, ny = round(px * GRID), round(py * GRID)
            out.signed(nx - x)
            out.signed(ny - y)
            x, y = nx, ny
    head = json.dumps(
        {
            "west": round(square.lon - square.wide, 6),
            "east": round(square.lon + square.wide, 6),
            "south": round(square.lat - square.high, 6),
            "north": round(square.lat + square.high, 6),
            "size": SIZE,
            "lowest": lowest,
            "step": STEP,
            "wet": WET,
            "grid": GRID,
            "roads": len(roads),
        },
        separators=(",", ":"),
    ).encode()
    return gzip.compress(struct.pack("<I", len(head)) + head + bytes(out.data), 9, mtime=0)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    with httpx.Client(timeout=60) as client:
        for name, (lat, lon) in PLACES.items():
            square = Square(lat, lon)
            ground = heights(client, square)
            roads, water = streets(client, square)
            data = pack(square, ground, water, roads)
            (OUT / f"{name}.bin").write_bytes(data)
            points = sum(len(line) for _, line in roads)
            print(
                f"{name}: {len(data) / 1024:.0f} KB, {ground.min():.0f} to {ground.max():.0f} m, "
                f"{len(roads)} streets with {points} points, {(water > 100).mean():.1%} water"
            )


if __name__ == "__main__":
    main()
