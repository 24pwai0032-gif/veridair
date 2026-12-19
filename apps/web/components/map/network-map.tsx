"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import type { Map as MapLibre, Marker } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { useTheme, type Theme } from "@/components/shell/theme";
import { Skeleton } from "@/components/ui/primitives";

export type MapPoint = {
  id: string;
  name: string;
  lat: number;
  lon: number;
  color: string | null;
  label: string;
  alert?: boolean;
};

const STYLE = {
  dark: "https://tiles.openfreemap.org/styles/dark",
  light: "https://tiles.openfreemap.org/styles/positron",
};

/**
 * Starting a map or changing its colours takes a moment, longer without a graphics card. Waiting
 * for a quiet one lets clicks and keys go first.
 */
const idle = () =>
  new Promise<void>((done) => {
    if ("requestIdleCallback" in window) requestIdleCallback(() => done(), { timeout: 2000 });
    else setTimeout(done, 50);
  });

/** Fills its parent. Dots are real buttons, so the map works from the keyboard. */
export default function NetworkMap({
  points,
  onSelect,
  theme: fixed,
}: {
  points: MapPoint[];
  onSelect?: (id: string) => void;
  theme?: Theme;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibre | null>(null);
  const markers = useRef<Marker[]>([]);
  const select = useRef(onSelect);
  const chosen = useTheme();
  const theme = fixed ?? chosen;
  const firstTheme = useRef(theme);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    select.current = onSelect;
  });

  useEffect(() => {
    let gone = false;
    void (async () => {
      const maplibre = await import("maplibre-gl");
      await idle();
      if (gone || !box.current) return;
      // Left alone, MapLibre looks for this file beside its own, where a bundler never puts it.
      maplibre.setWorkerUrl(
        new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href,
      );
      const created = new maplibre.Map({
        container: box.current,
        style: STYLE[firstTheme.current],
        center: [0, 20],
        zoom: 1,
        attributionControl: { compact: true },
        cooperativeGestures: true,
        fadeDuration: 0, // each step of a fade draws the whole map again
      });
      created.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");
      created.once("idle", () => box.current?.setAttribute("data-drawn", "")); // for the speed test
      map.current = created;
      setReady(true);
    })();
    return () => {
      gone = true;
      map.current?.remove();
      map.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    if (!ready || theme === firstTheme.current) return;
    let gone = false;
    void idle().then(() => {
      if (gone) return;
      firstTheme.current = theme;
      map.current?.setStyle(STYLE[theme]);
    });
    return () => {
      gone = true;
    };
  }, [theme, ready]);

  useEffect(() => {
    if (!ready || !map.current) return;
    const target = map.current;
    void import("maplibre-gl").then((maplibre) => {
      if (map.current !== target) return;
      markers.current.forEach((m) => m.remove());
      markers.current = points.map((point) => {
        const dot = document.createElement("button");
        dot.type = "button";
        dot.className = "map-dot";
        dot.title = `${point.name}: ${point.label}`;
        dot.setAttribute("aria-label", dot.title);
        dot.style.setProperty("--dot", point.color ?? "transparent");
        if (point.alert) dot.dataset.alert = "";
        dot.onclick = () => select.current?.(point.id);
        return new maplibre.Marker({ element: dot })
          .setLngLat([point.lon, point.lat])
          .addTo(target);
      });
    });
  }, [points, ready]);

  // Move only when the set of places changes, not every time a value refreshes.
  const places = points.map((p) => `${p.id}:${p.lat},${p.lon}`).join("|");
  const latest = useRef(points);
  useEffect(() => {
    latest.current = points;
  });
  useEffect(() => {
    if (!ready || !map.current || !places) return;
    const lons = latest.current.map((p) => p.lon);
    const lats = latest.current.map((p) => p.lat);
    map.current.fitBounds(
      [
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)],
      ],
      { padding: 56, maxZoom: 13, duration: 0 },
    );
  }, [places, ready]);

  return (
    <div className="relative h-full">
      {!ready && <Skeleton className="absolute inset-0" />}
      <div ref={box} className="size-full" />
    </div>
  );
}
