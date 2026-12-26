import { describe, expect, it } from "vitest";
import { insideOf, oneOfEach, thinned, tileAt, tilesAround } from "@/components/world/tiles";

describe("tiles", () => {
  it("knows which tile a place is on", () => {
    expect(tileAt({ lat: 0, lon: 0 }, 1)).toEqual({ x: 1, y: 1 });
    expect(tileAt({ lat: 85.0511, lon: -180 }, 3).y).toBeCloseTo(0, 3);
    const { x, y } = tileAt({ lat: 35.3, lon: 75.63 }, 9); // Skardu
    expect([Math.floor(x), Math.floor(y)]).toEqual([363, 202]);
  });
  it("finds all tiles around a place", () => {
    const tiles = tilesAround({ lat: 35.3, lon: 75.63 }, 9, 38);
    expect(tiles).toHaveLength(6);
    expect(tiles[0]).toEqual({ x: 362, y: 201 });
    expect(tiles.at(-1)).toEqual({ x: 364, y: 202 });
  });
  it("goes on past the date line, and stops at the edge of the map", () => {
    const fiji = tilesAround({ lat: -17.8, lon: 179.9 }, 9, 38).map(({ x }) => x);
    expect(new Set(fiji)).toEqual(new Set([511, 512]));
    expect(tilesAround({ lat: 85, lon: 0 }, 4, 38).every(({ y }) => y >= 0)).toBe(true);
  });
});

describe("streets", () => {
  const line = (...points: [number, number][]) => points.map(([x, y]) => ({ x, y }));
  it("are cut where they leave a tile, and drawn once by the tile they begin in", () => {
    const street = line([-5, 5], [2, 5], [8, 5], [12, 5], [15, 5], [9, 6], [7, 6]);
    expect(insideOf(street, 10)).toEqual([line([2, 5], [8, 5], [12, 5]), line([9, 6], [7, 6])]);
    expect(insideOf(line([11, 1], [12, 1]), 10)).toEqual([]);
  });
  it("lose points that are too close, but never their ends", () => {
    const metre = 1 / 76_000; // the land is 76 km wide
    const street = line(
      [0, 0],
      [20 * metre, 0],
      [90 * metre, 0],
      [100 * metre, 0],
      [105 * metre, 0],
    );
    const kept = Array.from(thinned(street, 80)).filter((_, i) => i % 2 === 0);
    expect(kept.map((x) => Math.round(x / metre))).toEqual([0, 90, 105]);
  });
  it("with a line for each direction are drawn once", () => {
    const along = (y: number, kind: number) => ({
      kind,
      points: Float32Array.from({ length: 40 }, (_, i) => (i % 2 ? y : 0.2 + i / 400)),
    });
    const [north, south, other] = [along(0.5, 0), along(0.5004, 0), along(0.52, 1)];
    expect(oneOfEach([other, north, south])).toEqual([north, other]);
  });
});
