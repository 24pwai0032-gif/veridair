/** How dusty the sky looks. Pages set it from a measurement and the sky eases towards it. */
const CLEAR = 0.12;
let level = CLEAR;
const listeners = new Set<() => void>();

/** 0 is clean air. 75 µg/m³ and above fills the sky, which keeps everyday differences visible. */
export const hazeOf = (pm25: number | null | undefined) =>
  pm25 == null ? CLEAR : Math.min(Math.max(pm25 / 75, 0.04), 1);

export const air = {
  get: () => level,
  set(next: number) {
    if (next === level) return;
    level = next;
    listeners.forEach((notify) => notify());
  },
  subscribe(notify: () => void) {
    listeners.add(notify);
    return () => void listeners.delete(notify);
  },
};
