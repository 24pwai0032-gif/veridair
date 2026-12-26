"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import type { LngLatBoundsLike, Map as MapLibre, Marker } from "maplibre-gl";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useTheme } from "@/components/shell/theme";
import { cx } from "@/components/ui/primitives";
import { middle } from "@/components/world/land";
import type { Place } from "@/components/world/scene";
import { graphicsReady, idle } from "@/lib/graphics";
import { stack, tether } from "@/lib/labels";
import { cityStyle } from "./style";

/** Above 60 degrees, MapLibre asks for larger tiles in the distance: 18 to fetch instead of 50. */
const LEAN = { pitch: 61, bearing: -32 };

/** Every site in one view, or one site from close by, where its streets have houses. */
function show(map: MapLibre, places: Place[], picked: string | null, jump: boolean) {
  // From Tailwind's xl on, a list lies over the right side, and the far end fades into the sky.
  const wide = matchMedia("(min-width: 1280px)").matches;
  map.setPadding({ left: 0, right: wide ? 400 : 0, top: wide ? 200 : 120, bottom: 0 });
  const site = places.find((p) => p.id === picked);
  const duration = jump || document.documentElement.dataset.software !== undefined ? 0 : 2600;
  if (site) {
    const center: [number, number] = [site.lon, site.lat];
    return map.flyTo({ center, zoom: 15.3, pitch: 64, bearing: 18, duration, curve: 1.2 });
  }
  const side = (key: "lon" | "lat", of: (...all: number[]) => number) =>
    of(...places.map((p) => p[key]));
  const bounds: LngLatBoundsLike = [
    [side("lon", Math.min), side("lat", Math.min)],
    [side("lon", Math.max), side("lat", Math.max)],
  ];
  const camera = map.cameraForBounds(bounds, { padding: 40, maxZoom: 13.6, ...LEAN });
  if (camera) map.flyTo({ ...camera, ...LEAN, duration, curve: 1.2 });
}

/**
 * The network's city, tilted, with a tube of light at every site. The tubes are real buttons, so the
 * map works from the keyboard. Fills its parent.
 */
export default function NetworkMap({
  places,
  picked,
  onPick,
  onFail,
}: {
  places: Place[];
  picked: string | null;
  onPick: (id: string) => void;
  /** Called where a map can't be drawn. */
  onFail: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const failed = useRef(onFail);
  const theme = useTheme();
  const drawn = useRef(theme);
  const [map, setMap] = useState<MapLibre | null>(null);
  const [spots, setSpots] = useState<Record<string, HTMLElement>>({});
  const arrange = useRef(() => {});
  const latest = useRef(places);
  useEffect(() => {
    latest.current = places;
  });

  useEffect(() => {
    let gone = false;
    let created: MapLibre | undefined;
    void (async () => {
      const maplibre = await import("maplibre-gl");
      await graphicsReady();
      if (gone || !box.current) return;
      // Left alone, MapLibre looks for this file beside its own, where a bundler never puts it.
      maplibre.setWorkerUrl(
        new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href,
      );
      created = new maplibre.Map({
        container: box.current,
        style: cityStyle(drawn.current),
        center: middle(latest.current),
        zoom: 11,
        ...LEAN,
        maxPitch: 70,
        attributionControl: false,
        cooperativeGestures: true,
        fadeDuration: 0, // each step of a fade draws the whole map again
      });
      created.addControl(new maplibre.AttributionControl({ compact: true }), "bottom-left");
      created.addControl(new maplibre.NavigationControl({ visualizePitch: true }), "bottom-left");
      created.once("idle", () => box.current?.setAttribute("data-streets", ""));
      setMap(created);
    })().catch(() => !gone && failed.current());
    return () => {
      gone = true;
      created?.remove();
      setMap(null);
    };
  }, []);

  useEffect(() => {
    if (!map || theme === drawn.current) return;
    let gone = false;
    void idle().then(() => {
      if (gone) return;
      drawn.current = theme;
      map.setStyle(cityStyle(theme));
    });
    return () => {
      gone = true;
    };
  }, [theme, map]);

  // Act only when the set of places changes, not every time a value refreshes.
  const set = places.map((p) => `${p.id}:${p.lat},${p.lon}`).join("|");
  useEffect(() => {
    if (!map || !set) return;
    let markers: Marker[] = [];
    const order: number[] = [];
    const lean = () => {
      const angle = (map.getPitch() * Math.PI) / 180;
      box.current?.style.setProperty("--up", Math.sin(angle).toFixed(3));
      box.current?.style.setProperty("--flat", Math.cos(angle).toFixed(3));
      const seen = markers.map((marker) => {
        const { x, y } = map.project(marker.getLngLat());
        const element = marker.getElement();
        const label = element.querySelector<HTMLElement>("[data-label]");
        const [width, height] = [label?.offsetWidth ?? 0, label?.offsetHeight ?? 0];
        return { element, x, y: y - element.offsetHeight + height, width, height, foot: y };
      });
      const lows = stack(seen, order);
      const placed = seen.map((one, i) => ({ ...one, low: lows[i]! }));
      for (const one of placed) {
        const { style } = one.element;
        style.setProperty("--raise", `${(one.y - one.low).toFixed(1)}px`);
        style.setProperty("--line", `${tether(one, placed).toFixed(1)}px`);
        // The nearer one stands in front, and one in the far end fades with the ground under it.
        const down = one.foot / map.getContainer().clientHeight;
        style.zIndex = `${Math.round(down * 100) + 100}`;
        style.filter = `opacity(${Math.min(Math.max(down * 6 - 1, 0), 1).toFixed(2)})`;
      }
    };
    let gone = false;
    void import("maplibre-gl").then((maplibre) => {
      if (gone) return;
      const made: Record<string, HTMLElement> = {};
      markers = latest.current.map((place) => {
        const element = (made[place.id] = document.createElement("div"));
        return new maplibre.Marker({ element, anchor: "bottom" })
          .setLngLat([place.lon, place.lat])
          .addTo(map);
      });
      setSpots(made);
      arrange.current = lean;
      map.on("move", lean);
      box.current?.setAttribute("data-drawn", ""); // for the tests
    });
    return () => {
      gone = true;
      arrange.current = () => {};
      map.off("move", lean);
      markers.forEach((marker) => marker.remove());
      setSpots({});
    };
  }, [set, map]);

  // Once the labels are there, and when their text changes.
  useEffect(() => arrange.current(), [spots, places]);

  const shown = useRef(false);
  useEffect(() => {
    if (!map || !set) return;
    show(map, latest.current, picked, !shown.current);
    shown.current = true;
  }, [set, map, picked]);

  return (
    <div ref={box} className="city size-full">
      {places.map((place) => {
        const spot = spots[place.id];
        return (
          spot &&
          createPortal(
            <button
              type="button"
              className="beam"
              aria-pressed={place.id === picked}
              aria-label={`${place.name}: ${place.label}`}
              data-alert={place.alert || undefined}
              onClick={() => onPick(place.id)}
              style={
                { "--dot": place.color ?? "var(--muted)", "--tall": place.tall } as CSSProperties
              }
            >
              <span
                data-label
                className={cx(
                  "relative z-10 block rounded-sm px-2 py-1 text-center leading-tight whitespace-nowrap",
                  place.id === picked ? "bg-solid text-text shadow-lg" : "halo",
                )}
              >
                <span className="num block font-medium sm:text-lg">{place.text}</span>
                <span className="text-xs max-sm:hidden">{place.name}</span>
              </span>
              <span className="tube" />
            </button>,
            spot,
          )
        );
      })}
    </div>
  );
}
