import type { Schemas } from "./api/client";

export const POLLUTANTS: Record<Schemas["SensorOut"]["pollutant"], string> = {
  pm25: "PM2.5",
  no2: "NO₂",
  co: "CO",
  o3: "O₃",
  nox: "NOₓ",
  nmhc: "NMHC",
};
const UNITS: Record<string, string> = { "ug/m3": "µg/m³", "mg/m3": "mg/m³", raw: "raw signal" };

export const unitLabel = (unit: string) => UNITS[unit] ?? unit;

/** Creating a formatter is slow and using one is quick, so each is created once, when needed. */
function once<T>(create: () => T) {
  let made: T | undefined;
  return () => (made ??= create());
}
const decimals = [0, 1, 2].map((most) =>
  once(() => new Intl.NumberFormat("en", { maximumFractionDigits: most })),
);
export function dateFormat(options: Intl.DateTimeFormatOptions) {
  const formatter = once(() => new Intl.DateTimeFormat("en-GB", options));
  // A plain date such as 2026-12-01 is the same day everywhere. JavaScript would take it as
  // midnight in Greenwich, which is still the day before in America.
  return (when: string | number) => {
    const plain = typeof when === "string" && when.length === 10;
    return formatter().format(new Date(plain ? `${when}T00:00` : when));
  };
}

/** Three significant figures suit sensor data; whole numbers keep their digits. */
export function number(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "–";
  const size = Math.abs(value);
  const digits = size >= 100 ? 0 : size >= 10 ? 1 : 2;
  return decimals[digits]!().format(value);
}

/** A score between 0 and 1. Always two decimals, so that scores in a column can be compared. */
export const score = (value: number | null | undefined) => (value == null ? "–" : value.toFixed(2));

// The first use makes the browser load its language data, which is slow on a slow computer. In a
// turn of its own, that isn't added to the work of showing a page's data.
if (typeof window !== "undefined") setTimeout(() => number(0));

export const percent = (share: number, digits = 0) => `${(share * 100).toFixed(digits)}%`;

export function ago(when: string | number, now = Date.now()): string {
  const minutes = Math.round((now - new Date(when).getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

export const day = dateFormat({ day: "numeric", month: "short", year: "numeric" });
export const dateTime = dateFormat({
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** "US EPA AQI (2024 PM2.5 update)" without the part in brackets, for tight places. */
export const shortName = (standard: string) => standard.replace(/ \(.*\)$/, "");

/** The next round number, for the end of an axis. */
export function roundUp(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => s * power >= value) ?? 10;
  return Number((step * power).toPrecision(3));
}

/** Round steps from 0 to the end of an axis, at most five of them. */
export function steps(end: number): number[] {
  const power = 10 ** Math.floor(Math.log10(end / 5));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * power).find((s) => end / s < 5.01)!;
  return Array.from({ length: Math.floor(end / step + 0.01) + 1 }, (_, i) =>
    Number((i * step).toPrecision(6)),
  );
}

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en")} ${count === 1 ? one : many}`;
