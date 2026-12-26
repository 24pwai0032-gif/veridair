import { useSyncExternalStore } from "react";
import type { Spot } from "@/lib/world/geo";
import type { Place as Town } from "@/lib/world/places";
import type { Beacon, Lens, Tip } from "./world-scene";

/** A site as the valley shows it: a short text over its name, and a longer one for screen readers. */
export type Place = Beacon & { name: string; text: string; value: number | null; label: string };

type Scene = {
  /** The town in the middle. Null on pages that show the places of a network, wherever they are. */
  home: Spot | null;
  /** Null until a page knows them. A page without sites shows the valley on its own. */
  places: Place[] | null;
  picked: string | null;
  /** The PM2.5 in the air, in µg/m³. Null when nobody has measured it. */
  dust: number | null;
  /** True where 3D can't be drawn. */
  flat: boolean;
  /** Whether the processor has to draw, for lack of a graphics card. Null until that is known. */
  software: boolean | null;
};

let now: Scene = {
  home: null,
  places: null,
  picked: null,
  dust: null,
  flat: false,
  software: null,
};
const listeners = new Set<() => void>();

/** What the valley behind the pages shows. Pages set it, and backdrop.tsx draws it. */
export const scene = {
  get: () => now,
  set(part: Partial<Scene>) {
    const same = Object.entries(part).every(([k, v]) => Object.is(now[k as keyof Scene], v));
    if (same) return;
    now = { ...now, ...part };
    listeners.forEach((notify) => notify());
  },
  subscribe(notify: () => void) {
    listeners.add(notify);
    return () => void listeners.delete(notify);
  },
  /** The town that somebody picked on another page, until the page about the world shows it. */
  visit: null as Town | null,
  /** Moves the labels of the columns, while a page has any. */
  onTips: null as ((tips: Tip[], still: boolean) => void) | null,
  /** Turns the view by hand, once there is one. */
  drag: null as ((pixels: number) => void) | null,
  /** The part of the picture that shows clean air, and what moves its frame along with it. */
  lens: null as Lens | null,
  onLens: null as ((x: number, y: number) => void) | null,
  onFocus: null as ((lens: Lens | null) => void) | null,
  focus(lens: Lens | null) {
    scene.lens = lens;
    scene.onFocus?.(lens);
  },
};

/** Whether 3D can't be drawn here. That is known only a moment after the page has opened. */
export const useFlat = () =>
  useSyncExternalStore(
    scene.subscribe,
    () => now.flat,
    () => false,
  );

/** 0 is clean air. 75 µg/m³ and above fills the sky, which keeps everyday differences visible. */
export const hazeOf = (dust: number | null) =>
  dust == null ? 0.12 : Math.min(Math.max(dust / 75, 0.04), 1);

/** A column for a value. Unknown isn't zero, so it gets a stub, a little lower than any value. */
export const tallOf = (value: number | null, highest: number) =>
  value == null ? 0.06 : Math.max(value / Math.max(highest, 35), 0.08);
