"use client";

import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTheme } from "@/components/shell/theme";
import { Sky, type SkyHandle } from "@/components/sky/sky";
import { graphicsReady } from "@/lib/graphics";
import { kmBetween, middle, type Parts, type Spot } from "./land";
import { hazeOf, type Place, scene } from "./scene";
import { type Screen, settingOf } from "./views";
import type { World } from "./world-scene";

/** Shown while there are no sites, for example before signing in. */
const HOME: Spot = { lat: 34.006, lon: 71.495 };
const QUIET = 30; // µg/m³ to draw when nobody has measured any
const SAME_KM = 8; // networks this close together stand on the same land
const NO_PLACES: Place[] = [];

/** Where Tailwind's md, lg and xl begin, because the layout of the pages changes there too. */
const SCREENS: [Screen, number][] = [
  ["wide", 1280],
  ["laptop", 1024],
  ["tablet", 768],
];
const from = (width: number) => matchMedia(`(min-width: ${width}px)`);
const onScreen = (notify: () => void) => {
  const queries = SCREENS.map(([, width]) => from(width));
  queries.forEach((query) => query.addEventListener("change", notify));
  return () => queries.forEach((query) => query.removeEventListener("change", notify));
};
const screenNow = () => SCREENS.find(([, width]) => from(width).matches)?.[0] ?? "phone";

function loadLand(mid: Spot): Promise<Parts> {
  return new Promise((done, failed) => {
    const worker = new Worker(new URL("./land-worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<Parts>) => {
      worker.terminate();
      done(data);
    };
    worker.onerror = failed;
    worker.postMessage(mid);
  });
}

/** The valley behind every page. It stays while pages change, so the camera can fly between them. */
export function Backdrop() {
  const path = usePathname();
  const screen = useSyncExternalStore(onScreen, screenNow, () => "wide" as const);
  const setting = useMemo(() => settingOf(path, screen), [path, screen]);
  const set = useSyncExternalStore(scene.subscribe, scene.get, scene.get);
  const { picked, dust, software } = set;
  const places = setting.bare ? NO_PLACES : set.places;
  // Without a graphics card, a picture that only lies behind panels isn't worth the wait.
  const wanted = software === null ? null : !software || setting.main;
  const chosen = useTheme();
  const theme = setting.dusk ? "dark" : chosen;

  const box = useRef<HTMLDivElement>(null);
  const sky = useRef<SkyHandle>(null);
  const world = useRef<World | null>(null);
  const latest = useRef({ setting, places, picked, dust, theme, wanted });
  const start = useRef<(() => void) | null>(null);

  // The land changes only for a network somewhere else. Pages without sites keep what is there.
  const [home, setHome] = useState<Spot | null>(null);
  const goal = places?.length ? middle(places) : (home ?? HOME);
  if (places && (!home || kmBetween(home, goal) > SAME_KM)) setHome(goal);

  useEffect(() => {
    latest.current = { setting, places, picked, dust, theme, wanted };
    const { view, live, follow } = setting;
    sky.current?.look({ haze: hazeOf(dust), day: theme === "light" ? 1 : 0, rest: !live });
    if (!world.current) sky.current?.place(view.horizon * innerHeight, 0, true);
    box.current!.hidden = wanted === false;
    if (wanted) start.current?.();
    if (!world.current) return;
    world.current.mark(places ?? []);
    world.current.show({ dust: dust ?? QUIET, day: theme === "light", picked, live, follow });
    world.current.fly(view);
  });

  useEffect(() => {
    if (!home) return;
    let gone = false;
    const parent = box.current!;
    const needed = new Promise<void>((done) => {
      start.current = done;
      if (latest.current.wanted) done();
    });
    void (async () => {
      const [{ createWorld }, land] = await Promise.all([
        import("./world-scene"),
        loadLand(home),
        graphicsReady(),
      ]);
      if (scene.get().software) await needed;
      if (gone) return;
      const { setting, places, picked, dust, theme } = latest.current;
      const { view, live, follow } = setting;
      const css = getComputedStyle(parent);
      const read = (name: string) => css.getPropertyValue(name).trim();
      const made = createWorld(
        parent,
        land,
        home,
        {
          view,
          look: { dust: dust ?? QUIET, day: theme === "light", picked, live, follow },
          lens: scene.lens,
          alarm: read("--danger"),
          line: read("--terrain-line"),
          none: read("--muted"),
        },
        {
          onTips: (tips, still) => scene.onTips?.(tips, still),
          onSky: (horizon, sun) => sky.current?.place(horizon, sun),
          onLens: (x, y) => scene.onLens?.(x, y),
          onDrawn: () => (parent.dataset.drawn = ""),
        },
      );
      if (!made) {
        parent.dataset.drawn = "";
        return scene.set({ flat: true });
      }
      made.mark(places ?? []);
      world.current = made;
      scene.drag = made.drag;
      scene.onFocus = made.focus;
    })().catch(() => scene.set({ flat: true }));
    return () => {
      gone = true;
      scene.drag = scene.onFocus = null;
      delete parent.dataset.drawn;
      world.current?.dispose();
      world.current = null;
    };
  }, [home]);

  return (
    <div aria-hidden data-theme={theme} className="sky fixed inset-0 -z-10 overflow-clip">
      <div className="drift absolute inset-x-0 top-0 h-[130lvh]">
        <Sky ref={sky} />
        <div
          ref={box}
          className="absolute inset-0 opacity-0 transition-opacity duration-1000 ease-out data-drawn:opacity-100"
        />
      </div>
    </div>
  );
}
