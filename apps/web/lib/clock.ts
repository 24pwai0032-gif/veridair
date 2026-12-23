"use client";

import { useSyncExternalStore } from "react";

const TICK = 30_000;
const everyTick = (notify: () => void) => {
  const timer = setInterval(notify, TICK);
  return () => clearInterval(timer);
};

/** The time to half a minute, so that "4 min ago" stays true on a page that stays open. */
export const useNow = () =>
  useSyncExternalStore(
    everyTick,
    () => Math.floor(Date.now() / TICK) * TICK,
    () => 0,
  );

let arrival = 0;
const listeners = new Set<() => void>();
const onArrival = (notify: () => void) => {
  listeners.add(notify);
  return () => void listeners.delete(notify);
};

/** When new readings last came in. Date ranges that end now move on when this changes. */
export const useArrival = () =>
  useSyncExternalStore(
    onArrival,
    () => arrival,
    () => 0,
  );

export function readingsArrived() {
  arrival = Date.now();
  for (const notify of listeners) notify();
}
