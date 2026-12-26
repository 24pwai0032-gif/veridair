import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl";
import type { Theme } from "@/components/shell/theme";

/** The index of the map's tiles. */
export const STREETS = "https://tiles.openfreemap.org/planet";

/** The main roads glow at night like the ones on the valley's floor. By day they are brick red. */
const COLORS = {
  dark: {
    ground: "#0c1418",
    green: "#111f22",
    water: "#1d4450",
    street: "#33464e",
    road: "#ffc08f",
    glow: "#ff7f35",
    house: "#2c4048",
    light: "#ffc9a3",
    text: "#c3d0d4",
  },
  light: {
    ground: "#dae4e6",
    green: "#c9dace",
    water: "#86b6c5",
    street: "#ffffff",
    road: "#c4602f",
    glow: "#ffffff",
    house: "#f4f7f7",
    light: "#ffffff",
    text: "#30444d",
  },
};

const MAIN = ["motorway", "trunk", "primary", "secondary"];

const byZoom = (...stops: number[]): ExpressionSpecification => [
  "interpolate",
  ["exponential", 1.5],
  ["zoom"],
  ...stops,
];

/** The city in few layers, so that it stays quick to draw when the map is tilted. */
export function cityStyle(theme: Theme): StyleSpecification {
  const color = COLORS[theme];
  const night = theme === "dark";
  const from = (layer: string) => ({ source: "city", "source-layer": layer }) as const;
  const round = { "line-cap": "round", "line-join": "round" } as const;
  const isMain: ExpressionSpecification = ["in", ["get", "class"], ["literal", MAIN]];
  const names = (id: string, classes: string[], minzoom: number): LayerSpecification => ({
    id,
    type: "symbol",
    ...from("place"),
    minzoom,
    filter: ["in", ["get", "class"], ["literal", classes]],
    layout: {
      // Other scripts would need a plugin to be written properly, so those names stay away.
      "text-field": ["coalesce", ["get", "name:en"], ["get", "name:latin"], ""],
      "text-font": ["Noto Sans Regular"],
      "text-size": ["match", ["get", "class"], "city", 14, 11],
      "text-padding": 14,
      "text-max-width": 8,
      "symbol-sort-key": ["coalesce", ["get", "rank"], 99],
    },
    paint: {
      "text-color": color.text,
      "text-halo-color": color.ground,
      "text-halo-width": 1.6,
      "text-opacity": 0.85,
    },
  });
  const layers: LayerSpecification[] = [
    { id: "ground", type: "background", paint: { "background-color": color.ground } },
    {
      id: "green",
      type: "fill",
      ...from("landcover"),
      filter: ["in", ["get", "class"], ["literal", ["wood", "grass", "farmland"]]],
      paint: { "fill-color": color.green, "fill-opacity": 0.7 },
    },
    { id: "water", type: "fill", ...from("water"), paint: { "fill-color": color.water } },
    {
      id: "rivers",
      type: "line",
      ...from("waterway"),
      layout: round,
      paint: { "line-color": color.water, "line-width": byZoom(9, 0.8, 16, 7) },
    },
    {
      id: "runway",
      type: "line",
      ...from("aeroway"),
      filter: ["==", ["get", "class"], "runway"],
      paint: { "line-color": color.street, "line-width": byZoom(10, 1.5, 16, 40) },
    },
    {
      id: "streets",
      type: "line",
      ...from("transportation"),
      filter: ["in", ["get", "class"], ["literal", ["tertiary", "minor", "service"]]],
      layout: round,
      paint: {
        "line-color": color.street,
        "line-width": byZoom(11, 0.6, 14, 1.6, 17, 9),
        "line-opacity": night ? 0.75 : 0.95,
      },
    },
    {
      id: "glow",
      type: "line",
      ...from("transportation"),
      filter: isMain,
      layout: round,
      paint: {
        "line-color": color.glow,
        "line-width": byZoom(9, 3, 13, night ? 13 : 6, 16, night ? 44 : 18),
        "line-blur": byZoom(9, 3, 13, night ? 12 : 1, 16, night ? 40 : 2),
        "line-opacity": night ? 0.55 : 0.9,
      },
    },
    {
      id: "roads",
      type: "line",
      ...from("transportation"),
      filter: isMain,
      layout: round,
      paint: { "line-color": color.road, "line-width": byZoom(9, 0.8, 13, 2, 16, 8) },
    },
    {
      id: "houses",
      type: "fill-extrusion",
      ...from("building"),
      minzoom: 13,
      filter: ["!=", ["get", "hide_3d"], true],
      paint: {
        "fill-extrusion-color": color.house,
        "fill-extrusion-height": ["coalesce", ["get", "render_height"], 5],
        "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
        "fill-extrusion-opacity": 0.9,
      },
    },
    names("villages", ["village", "suburb"], 12.5),
    names("towns", ["city", "town"], 0),
  ];
  return {
    version: 8,
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: { city: { type: "vector", url: STREETS } },
    // The low sun of the valley, from the west.
    light: {
      anchor: "map",
      color: color.light,
      intensity: night ? 0.45 : 0.2, // by day, darker walls look like specks from afar
      position: [1.2, 265, 55],
    },
    layers,
  };
}
