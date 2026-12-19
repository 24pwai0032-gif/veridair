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

/** Three significant figures suit sensor data; whole numbers keep their digits. */
export function number(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "–";
  const size = Math.abs(value);
  const digits = size >= 100 ? 0 : size >= 10 ? 1 : 2;
  return value.toLocaleString("en", { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

export const percent = (share: number, digits = 0) => `${(share * 100).toFixed(digits)}%`;

export function ago(iso: string, now = Date.now()): string {
  const minutes = Math.round((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

export const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en")} ${count === 1 ? one : many}`;
