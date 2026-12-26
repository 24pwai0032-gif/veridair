import standard from "./bands.json";

/** The official categories for a 24-hour average of PM2.5 (scripts/world.py bands). */
export const CATEGORIES = standard.bands.map((band, rank) => ({ ...band, rank }));
export type Category = (typeof CATEGORIES)[number];
export const { who: WHO } = standard;
export const INDEX = { name: standard.name, source_url: standard.source_url };

/** Values are cut to one decimal and not rounded, as the standard asks. */
export function categoryOf(pm25: number): Category {
  const scale = 10 ** standard.decimals;
  const cut = Math.floor(pm25 * scale + 1e-6) / scale;
  return CATEGORIES.findLast((band) => band.from <= cut + 1e-9) ?? CATEGORIES[0]!;
}
