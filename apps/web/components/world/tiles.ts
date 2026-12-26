/**
 * Reads the land around any place on Earth from open map tiles. For a few places scripts/land.py has
 * done the same ahead of time, and those come with the app.
 */
import { VectorTile, type VectorTileLayer } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { KM_LAT, kmBetween, kmLon, type Spot } from "@/lib/world/geo";
import { type Land, unpack } from "./land";

// Written out in full, so that the build finds the files.
const PACKED = [
  { lat: 34.006, lon: 71.495, url: () => new URL("./land/peshawar.bin", import.meta.url) },
  { lat: 37.03, lon: -76.38, url: () => new URL("./land/hampton.bin", import.meta.url) },
];
/** A packed place reaches 38 km to each side. Sites this near its middle see hills all around. */
const NEAR_KM = 22;

const HEIGHTS = "https://tiles.mapterhorn.com";
const STREETS = "https://tiles.openfreemap.org/planet";

/** Kilometres from the middle to each edge, and cells along each side, as in scripts/land.py. */
const HALF = 38;
const SIZE = 560;
const WET = 1120;
/** Pixels along each side of a tile with heights. */
const SIDE = 512;
/** Water and the main streets come from large tiles, the small streets of the town from fine ones.
 *  Points closer together than `least` metres are left out. */
const AROUND = { zoom: 9, reach: HALF, least: 80, ranks: [0, 1, 2] };
const TOWN = { zoom: 12, reach: 8, least: 30, ranks: [3, 4] };
const RANKS: Record<string, number> = {
  motorway: 0,
  trunk: 0,
  primary: 1,
  secondary: 2,
  tertiary: 3,
  minor: 4,
};
/** From here on, in kilometres, there are fewer and fewer small streets, so the town has no edge. */
const DENSE = 5;
/** How long to wait for all of it, for the main streets, and for the small ones after these. */
const LIMIT = 40_000;
const SOON = 5000;
const PATIENCE = 600;

type Tile = { x: number; y: number };
type Point = { x: number; y: number };
type MapTile = Tile & { zoom: number; layers: VectorTile["layers"] };

const RAD = Math.PI / 180;
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Where a place is on the world map of a zoom level, counted in tiles. */
export function tileAt({ lat, lon }: Spot, zoom: number): Tile {
  const n = 2 ** zoom;
  return {
    x: ((lon + 180) / 360) * n,
    y: ((Math.PI - Math.asinh(Math.tan(lat * RAD))) / (2 * Math.PI)) * n,
  };
}
const square = ({ lat, lon }: Spot, reach: number) => {
  const [high, wide] = [reach / KM_LAT, reach / kmLon(lat)];
  return { west: lon - wide, east: lon + wide, south: lat - high, north: lat + high };
};
/** All tiles within some kilometres of a place. Past the date line their numbers just go on. */
export function tilesAround(mid: Spot, zoom: number, reach: number): Tile[] {
  const { west, east, south, north } = square(mid, reach);
  const first = tileAt({ lat: north, lon: west }, zoom);
  const last = tileAt({ lat: south, lon: east }, zoom);
  const tiles: Tile[] = [];
  for (let x = Math.floor(first.x); x <= last.x; x++)
    for (let y = Math.max(Math.floor(first.y), 0); y <= Math.min(last.y, 2 ** zoom - 1); y++)
      tiles.push({ x, y });
  return tiles;
}
const wrapped = (x: number, zoom: number) => (x + 2 ** zoom) % 2 ** zoom;

/** Asks again where the connection drops, as it does now and then for one tile of many. */
async function load(url: string, signal: AbortSignal): Promise<Response> {
  for (let tries = 1; ; tries++) {
    const answer = await fetch(url, { signal }).catch(() => null);
    if (answer?.ok) return answer;
    if (tries === 3 || signal.aborted || (answer && answer.status < 500))
      throw new Error("This part of the map can’t be read");
    await wait(500 * tries);
  }
}

/** Metres above the sea on the land's own grid. Water is as high as its surface. */
async function readHeights(mid: Spot, signal: AbortSignal): Promise<Float32Array> {
  // Tiles with pixels of about 150 metres, because the grid can't show more.
  const zoom = Math.round(Math.log2((78_271 * Math.cos(mid.lat * RAD)) / 150));
  const tiles = tilesAround(mid, zoom, HALF);
  const { x: left, y: top } = tiles[0]!;
  const wide = (tiles.at(-1)!.x - left + 1) * SIDE;
  const high = (tiles.at(-1)!.y - top + 1) * SIDE;
  const pen = new OffscreenCanvas(wide, high).getContext("2d", { willReadFrequently: true })!;
  await Promise.all(
    tiles.map(async ({ x, y }) => {
      const answer = await load(`${HEIGHTS}/${zoom}/${wrapped(x, zoom)}/${y}.webp`, signal);
      const picture = await createImageBitmap(await answer.blob(), {
        colorSpaceConversion: "none",
      });
      pen.drawImage(picture, (x - left) * SIDE, (y - top) * SIDE);
    }),
  );
  const { data } = pen.getImageData(0, 0, wide, high);
  /** The colours of a pixel hold its height. */
  const metres = (i: number) =>
    data[i * 4]! * 256 + data[i * 4 + 1]! + data[i * 4 + 2]! / 256 - 32_768;

  const { west, east, south, north } = square(mid, HALF);
  /** The pixels that each row or column of the grid lies between. */
  const between = (tileOf: (share: number) => number, first: number, count: number) =>
    Array.from({ length: SIZE }, (_, i) => {
      const pixel = (tileOf(i / (SIZE - 1)) - first) * SIDE - 0.5;
      const inside = Math.min(Math.max(pixel, 0), count - 1.001);
      return [Math.floor(inside), inside % 1] as const;
    });
  const columns = between(
    (s) => tileAt({ lat: 0, lon: west + (east - west) * s }, zoom).x,
    left,
    wide,
  );
  const rows = between(
    (s) => tileAt({ lat: north - (north - south) * s, lon: 0 }, zoom).y,
    top,
    high,
  );
  return Float32Array.from({ length: SIZE * SIZE }, (_, i) => {
    const [x, fx] = columns[i % SIZE]!;
    const [y, fy] = rows[Math.floor(i / SIZE)]!;
    const at = y * wide + x;
    const upper = metres(at) * (1 - fx) + metres(at + 1) * fx;
    const lower = metres(at + wide) * (1 - fx) + metres(at + wide + 1) * fx;
    return upper * (1 - fy) + lower * fy;
  });
}

/** The map's tiles around a place. A few missing ones leave a gap, but without any it fails. */
async function readMap(
  mid: Spot,
  { zoom, reach }: typeof AROUND,
  template: Promise<string>,
  signal: AbortSignal,
): Promise<MapTile[]> {
  const url = await template;
  const read = await Promise.allSettled(
    tilesAround(mid, zoom, reach).map(async ({ x, y }): Promise<MapTile> => {
      const place = { "{z}": zoom, "{x}": wrapped(x, zoom), "{y}": y };
      const full = url.replace(/\{[xyz]\}/g, (part) => String(place[part as keyof typeof place]));
      const data = await (await load(full, signal)).arrayBuffer();
      return { x, y, zoom, layers: new VectorTile(new PbfReader(data)).layers };
    }),
  );
  const there = read.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
  if (!there.length) throw new Error("This part of the map can’t be read");
  return there;
}

/** The features of some classes. Tunnels have no lamps, and some rivers are dry most of the year. */
function* featuresOf(layer: VectorTileLayer | undefined, wanted?: string[]) {
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer!.feature(i);
    const { class: kind, brunnel, intermittent } = feature.properties;
    if (brunnel === "tunnel" || intermittent === 1) continue;
    if (wanted && !wanted.includes(String(kind))) continue;
    yield { kind: String(kind), extent: feature.extent, lines: feature.loadGeometry() };
  }
}

/** Turns points of a tile into shares of the land, from its north-west corner. */
function onLand(mid: Spot, { x: column, y: row, zoom }: MapTile) {
  const { west, east, south, north } = square(mid, HALF);
  const n = 2 ** zoom;
  return ({ x, y }: Point, extent: number): Point => {
    const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (row + y / extent)) / n))) / RAD;
    const lon = ((column + x / extent) / n) * 360 - 180;
    return { x: (lon - west) / (east - west), y: (north - lat) / (north - south) };
  };
}

/**
 * The parts of a line that begin inside a tile. Tiles overlap a little, so this is how each piece
 * of a street is drawn once, and streets still reach over the edge.
 */
export function insideOf(line: Point[], extent: number): Point[][] {
  const pieces: Point[][] = [];
  let piece: Point[] = [];
  for (const point of line) {
    const inside = point.x >= 0 && point.x < extent && point.y >= 0 && point.y < extent;
    if (inside || piece.length) piece.push(point);
    if (inside) continue;
    if (piece.length) pieces.push(piece);
    piece = [];
  }
  if (piece.length > 1) pieces.push(piece);
  return pieces;
}

/** A line without points that are closer together than some metres. Its ends stay where they are. */
export function thinned(line: Point[], least: number): Float32Array {
  const kept = [line[0]!];
  for (const point of line.slice(1, -1)) {
    const last = kept.at(-1)!;
    if (Math.hypot(point.x - last.x, point.y - last.y) * HALF * 2000 >= least) kept.push(point);
  }
  return Float32Array.from([...kept, line.at(-1)!].flatMap(({ x, y }) => [x, y]));
}

type Street = Land["streets"][number];
/** Large streets have a line for each direction. One of them is enough, or they shine too much. */
export function oneOfEach(streets: Street[]): Street[] {
  const side = 1200; // cells of 63 metres
  const taken = new Uint8Array(side * side);
  const cells = ({ points }: Street) =>
    Array.from({ length: points.length / 2 }, (_, i) => {
      const [x, y] = [points[i * 2]!, points[i * 2 + 1]!].map((v) => Math.floor(v * side));
      return [x!, y!] as const;
    }).filter(([x, y]) => x > 0 && y > 0 && x < side - 1 && y < side - 1);
  return streets
    .sort((a, b) => a.kind - b.kind || b.points.length - a.points.length)
    .filter((street) => {
      const all = cells(street);
      const beside = all.filter(([x, y]) => taken[y * side + x]).length;
      if (beside > all.length * 0.6) return false;
      for (const [x, y] of all)
        for (const row of [y - 1, y, y + 1]) taken.fill(1, row * side + x - 1, row * side + x + 2);
      return true;
    });
}

function streetsOf(mid: Spot, tiles: MapTile[], { ranks, least }: typeof AROUND) {
  const wanted = Object.keys(RANKS).filter((kind) => ranks.includes(RANKS[kind]!));
  const streets: Street[] = [];
  for (const tile of tiles) {
    const place = onLand(mid, tile);
    for (const { kind, extent, lines } of featuresOf(tile.layers.transportation, wanted))
      for (const piece of lines.flatMap((line) => insideOf(line, extent))) {
        const { x, y } = place(piece[0]!, extent);
        if (Math.min(x, y) < 0 || Math.max(x, y) > 1) continue;
        // The same street always has the same luck.
        const luck = Math.abs(Math.sin(x * 12_989.8 + y * 78_233) * 43_758.5) % 1;
        const far = (Math.hypot(x - 0.5, y - 0.5) * 2 * HALF - DENSE) / (TOWN.reach - DENSE);
        if (ranks === TOWN.ranks && luck < far) continue;
        const points = piece.map((point) => place(point, extent));
        streets.push({ kind: RANKS[kind]!, points: thinned(points, least) });
      }
  }
  return streets;
}

/** 1 where there is water: areas, and rivers that are too narrow to have one on this map. */
function waterOf(mid: Spot, tiles: MapTile[]): Uint8Array {
  const pen = new OffscreenCanvas(WET, WET).getContext("2d", { willReadFrequently: true })!;
  pen.lineWidth = 2;
  for (const tile of tiles) {
    const place = onLand(mid, tile);
    const trace = (lines: Point[][], extent: number) => {
      pen.beginPath();
      for (const line of lines)
        line.forEach((point, i) => {
          const { x, y } = place(point, extent);
          pen[i ? "lineTo" : "moveTo"](x * WET, y * WET);
        });
    };
    for (const { lines, extent } of featuresOf(tile.layers.water)) {
      trace(lines, extent);
      pen.fill();
    }
    for (const { lines, extent } of featuresOf(tile.layers.waterway, ["river"])) {
      trace(lines, extent);
      pen.stroke();
    }
  }
  const { data } = pen.getImageData(0, 0, WET, WET);
  return Uint8Array.from({ length: WET * WET }, (_, i) => (data[i * 4 + 3]! > 100 ? 1 : 0));
}

/** Everything that could be read. Nothing is made up: without heights the land is flat. */
function together(
  mid: Spot,
  heights: Float32Array | null,
  main: MapTile[] | null,
  town: MapTile[] | null,
): Land {
  const above = heights?.[Math.floor((SIZE * SIZE + SIZE) / 2)] ?? 0;
  const [wet, water] = main
    ? [WET, waterOf(mid, main)]
    : heights && above > 0
      ? [SIZE, Uint8Array.from(heights, (metres) => (metres <= 0 ? 1 : 0))]
      : [1, new Uint8Array(1)];
  return {
    ...square(mid, HALF),
    size: heights ? SIZE : 2,
    heights: heights ?? new Float32Array(4),
    wet,
    water,
    // The main streets come first, so their lamps stay the same when the small ones arrive.
    streets: [
      ...(main ? oneOfEach(streetsOf(mid, main, AROUND)) : []),
      ...(town ? streetsOf(mid, town, TOWN) : []),
    ],
  };
}

async function packed(url: URL): Promise<Land> {
  const { body, ok } = await fetch(url);
  if (!ok || !body) throw new Error("This land can't be read");
  const plain = body.pipeThrough(new DecompressionStream("gzip"));
  return unpack(new Uint8Array(await new Response(plain).arrayBuffer()));
}

/**
 * Shows the land once it has its hills and main streets, and again with the small streets. On a slow
 * connection it doesn't wait for the streets, but always for the hills: the camera chooses its side
 * by them, and flat land where there are mountains would be wrong.
 */
async function readLand(mid: Spot, show: (land: Land) => void) {
  const signal = AbortSignal.timeout(LIMIT);
  const template = load(STREETS, signal)
    .then((answer) => answer.json() as Promise<{ tiles: string[] }>)
    .then(({ tiles }) => tiles[0]!);
  let heights: Float32Array | null = null;
  let main: MapTile[] | null = null;
  let town: MapTile[] | null = null;
  const none = () => {}; // then the land goes without
  const hills = readHeights(mid, signal).then((read) => void (heights = read), none);
  const around = readMap(mid, AROUND, template, signal).then((read) => void (main = read), none);
  const small = hills
    .then(() => readMap(mid, TOWN, template, signal))
    .then((read) => void (town = read), none);
  const large = Promise.all([hills, around]);
  const all = Promise.all([large, small]);

  let shown = -1;
  const tell = () => {
    const there = [heights, main, town].filter(Boolean).length;
    if (there === shown) return;
    shown = there;
    show(together(mid, heights, main, town));
  };
  await Promise.race([
    all,
    large.then(() => wait(PATIENCE)),
    Promise.all([hills, wait(SOON)]).then(() => (heights ? null : large)),
  ]);
  tell();
  await large;
  tell();
  await all;
  tell();
}

/** Shows the land around a place, and shows it again when there is more of it. */
export async function landAround(mid: Spot, show: (land: Land) => void) {
  const near = PACKED.find((place) => kmBetween(place, mid) < NEAR_KM);
  const land = near && (await packed(near.url()).catch(() => null));
  if (land) show(land);
  else await readLand(mid, show);
}
