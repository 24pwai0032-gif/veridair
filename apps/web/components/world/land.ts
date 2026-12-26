/**
 * The real ground around a place: hills, water and streets, and what they become before they are
 * drawn. tiles.ts reads them. Both run in a worker (land-worker.ts), because this takes too long
 * for the page's thread.
 */
import { KM_LAT, kmLon, type Spot } from "@/lib/world/geo";

export type Land = {
  west: number;
  east: number;
  south: number;
  north: number;
  /** Metres above the sea, row by row from the north-west, `size` cells a side. */
  size: number;
  heights: Float32Array;
  /** 1 where there is water, `wet` cells a side. */
  wet: number;
  water: Uint8Array;
  /** Each street as its class (0 is the largest) and its points, from 0 to 1 across the land. */
  streets: { kind: number; points: Float32Array }[];
};

type Head = Pick<Land, "west" | "east" | "south" | "north" | "size" | "wet"> & {
  lowest: number;
  step: number;
  grid: number;
  roads: number;
};

/** Undo pack() of scripts/land.py. */
export function unpack(data: Uint8Array): Land {
  const length = new DataView(data.buffer, data.byteOffset).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(data.subarray(4, 4 + length))) as Head;
  let at = 4 + length;
  const next = () => {
    let value = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = data[at++]!;
      value |= (byte & 127) << shift;
      shift += 7;
    } while (byte > 127);
    return value;
  };
  const signed = () => {
    const value = next();
    return value & 1 ? -((value + 1) >> 1) : value >> 1;
  };

  const { size, wet, grid, lowest, step } = head;
  const levels = new Int32Array(size * size);
  for (let i = 0; i < levels.length; i++) {
    const [first, top] = [i % size === 0, i < size];
    const left = first ? 0 : levels[i - 1]!;
    const above = top ? 0 : levels[i - size]!;
    levels[i] = signed() + left + above - (first || top ? 0 : levels[i - size - 1]!);
  }
  const water = new Uint8Array(wet * wet);
  for (let i = 0, filled = 0; i < water.length; filled ^= 1) {
    const run = next();
    if (filled) water.fill(1, i, i + run);
    i += run;
  }
  let [x, y] = [0, 0];
  const streets = Array.from({ length: head.roads }, () => {
    const kind = next();
    const points = new Float32Array(next() * 2);
    for (let i = 0; i < points.length; i += 2) {
      points[i] = (x += signed()) / grid;
      points[i + 1] = (y += signed()) / grid;
    }
    return { kind, points };
  });
  const { west, east, south, north } = head;
  const heights = Float32Array.from(levels, (level) => lowest + level * step);
  return { west, east, south, north, size, heights, wet, water, streets };
}

/** Height smoothly between cells, at a place from 0 to 1 across the land. */
export function heightAt(
  { size, heights }: Pick<Land, "size" | "heights">,
  x: number,
  y: number,
): number {
  const [px, py] = [x, y].map((v) => Math.min(Math.max(v, 0), 1) * (size - 1)) as [number, number];
  const [ix, iy] = [Math.min(Math.floor(px), size - 2), Math.min(Math.floor(py), size - 2)];
  const [fx, fy] = [px - ix, py - iy];
  const at = iy * size + ix;
  const upper = heights[at]! * (1 - fx) + heights[at + 1]! * fx;
  const lower = heights[at + size]! * (1 - fx) + heights[at + size + 1]! * fx;
  return upper * (1 - fy) + lower * fy;
}

/** Heights are drawn this many times taller, as on most relief maps. Mountains that rise more than
 *  `HIGH` metres above a place are tall enough with less. */
const TALLER = 3;
const HIGH = 1200;
/** Metres between two lamps, for each class of street. */
const APART = [48, 60, 75, 95, 120];
const GLOW = 128;

/**
 * The land, ready for the graphics card. One unit is one kilometre, x runs east, z runs south, and
 * the middle of the network is at zero.
 */
export type Parts = {
  left: number;
  top: number;
  wide: number;
  high: number;
  size: number;
  /** How many times taller than wide everything is. */
  taller: number;
  heights: Float32Array;
  /** The same heights as half floats, which every graphics card can blend. */
  relief: Uint16Array;
  wet: number;
  water: Uint8Array;
  /** How bright a town is from above, `GLOW` cells a side. */
  glow: Uint8Array;
  /** Pairs of points, and the rank of their street from 0 (large) to 1. */
  streets: Float32Array;
  ranks: Float32Array;
  /** In no order, so that the first part of them is a thinner city. The kind is rank and chance. */
  lamps: Float32Array;
  kinds: Float32Array;
};

const [float, bits] = (() => {
  const one = new Float32Array(1);
  return [one, new Uint32Array(one.buffer)];
})();
function half(value: number): number {
  float[0] = value;
  const x = bits[0]!;
  const exponent = ((x >> 23) & 255) - 112;
  return exponent <= 0 ? 0 : ((x >> 16) & 0x8000) | (exponent << 10) | ((x >> 13) & 0x3ff);
}

/** The same numbers every time, so that the city never changes. */
export function chance(seed: number) {
  let state = seed;
  return () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647;
}

/** Sums the lamps in coarse cells and spreads them, for the glow above a town. */
function townGlow(
  lamps: number[],
  { left, top, wide, high }: Pick<Parts, "left" | "top" | "wide" | "high">,
) {
  let cells = new Float32Array(GLOW * GLOW);
  for (let i = 0; i < lamps.length; i += 3) {
    const x = Math.floor(((lamps[i]! - left) / wide) * GLOW);
    const y = Math.floor(((lamps[i + 2]! - top) / high) * GLOW);
    if (x >= 0 && y >= 0 && x < GLOW && y < GLOW) cells[y * GLOW + x]!++;
  }
  for (let pass = 0; pass < 3; pass++) {
    const next = new Float32Array(GLOW * GLOW);
    for (let y = 1; y < GLOW - 1; y++)
      for (let x = 1; x < GLOW - 1; x++) {
        let sum = 0;
        for (const row of [y - 1, y, y + 1])
          sum += cells[row * GLOW + x - 1]! + cells[row * GLOW + x]! + cells[row * GLOW + x + 1]!;
        next[y * GLOW + x] = sum / 9;
      }
    cells = next;
  }
  const bright = Float32Array.from(cells).sort()[Math.floor(cells.length * 0.996)] || 1;
  return Uint8Array.from(cells, (v) => Math.min((v / bright) * 255, 255));
}

/** Work out everything that can be known before drawing. */
export function prepare(land: Land, mid: Spot): Parts {
  const { size, wet } = land;
  const wide = (land.east - land.west) * kmLon((land.north + land.south) / 2);
  const high = (land.north - land.south) * KM_LAT;
  const [x0, y0] = [
    (mid.lon - land.west) / (land.east - land.west),
    (land.north - mid.lat) / (land.north - land.south),
  ];
  const [left, top] = [-x0 * wide, -y0 * high];
  const floor = heightAt(land, x0, y0);
  const peaks = Float32Array.from(land.heights).sort()[Math.floor(land.heights.length * 0.97)]!;
  const taller = TALLER * Math.min(HIGH / Math.max(peaks - floor, 1), 1);
  const heights = land.heights.map((metres) => ((metres - floor) / 1000) * taller);
  const at = (x: number, z: number) =>
    heightAt({ size, heights }, (x - left) / wide, (z - top) / high);

  // A lamp every few dozen metres along each street, a little out of line, as they are.
  const [streets, ranks, lamps, kinds]: number[][] = [[], [], [], []] as const;
  const random = chance(7);
  for (const { kind, points } of land.streets) {
    const rank = kind / 4;
    let wait = random() * APART[kind]!;
    for (let i = 2; i < points.length; i += 2) {
      const [ax, az] = [left + points[i - 2]! * wide, top + points[i - 1]! * high];
      const [bx, bz] = [left + points[i]! * wide, top + points[i + 1]! * high];
      streets!.push(ax, at(ax, az) + 0.012, az, bx, at(bx, bz) + 0.012, bz);
      ranks!.push(rank, rank);
      const metres = Math.hypot(bx - ax, bz - az) * 1000;
      for (; wait < metres; wait += APART[kind]! * (0.7 + 0.6 * random())) {
        const share = wait / metres;
        const x = ax + (bx - ax) * share + (random() - 0.5) * 0.02;
        const z = az + (bz - az) * share + (random() - 0.5) * 0.02;
        lamps!.push(x, at(x, z) + 0.03, z);
        kinds!.push(rank, random());
      }
      wait -= metres;
    }
  }
  const order = Uint32Array.from(
    kinds!.filter((_, i) => i % 2),
    (_, i) => i,
  );
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const shuffled = (list: number[], width: number) =>
    Float32Array.from(list, (_, i) => list[order[Math.floor(i / width)]! * width + (i % width)]!);

  return {
    left,
    top,
    wide,
    high,
    size,
    taller,
    heights,
    relief: Uint16Array.from(heights, half),
    wet,
    water: land.water.map((v) => v * 255),
    glow: townGlow(lamps!, { left, top, wide, high }),
    streets: Float32Array.from(streets!),
    ranks: Float32Array.from(ranks!),
    lamps: shuffled(lamps!, 3),
    kinds: shuffled(kinds!, 2),
  };
}
