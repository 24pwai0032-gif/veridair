"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";
import { useArrival } from "./clock";

export const PRESETS = {
  "24h": { label: "Last 24 hours", days: 1 },
  "7d": { label: "Last 7 days", days: 7 },
  "30d": { label: "Last 30 days", days: 30 },
  "90d": { label: "Last 90 days", days: 90 },
  "365d": { label: "Last 12 months", days: 365 },
} as const;
export type Preset = keyof typeof PRESETS;

const DEFAULT_PRESET: Preset = "30d";
const DEFAULT_STANDARD = "us_epa_2024";
const KEYS = ["range", "from", "to", "standard"];
const MINUTES = 5 * 60_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export type Range = { from: string; to: string; preset: Preset | null; label: string };

/** A range ending "now" is rounded to five minutes, so the same view keeps the same cache key. */
export function resolveRange(params: URLSearchParams, now = Date.now()): Range {
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  if (ISO_DAY.test(from) && ISO_DAY.test(to) && from <= to) {
    const end = new Date(`${to}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 1); // the last day is included
    return {
      from: `${from}T00:00:00.000Z`,
      to: end.toISOString(),
      preset: null,
      label: `${from} to ${to}`,
    };
  }
  const wanted = params.get("range") as Preset | null;
  const preset = wanted && Object.hasOwn(PRESETS, wanted) ? wanted : DEFAULT_PRESET;
  const end = Math.ceil(now / MINUTES) * MINUTES;
  return {
    from: new Date(end - PRESETS[preset].days * 86_400_000).toISOString(),
    to: new Date(end).toISOString(),
    preset,
    label: PRESETS[preset].label,
  };
}

const nowOr = (time: number) => Math.max(time, Date.now());

/** The range in a query string. It moves on when new readings come in, so that it includes them. */
export function useRange(query: string): Range {
  const arrival = useArrival();
  return useMemo(() => resolveRange(new URLSearchParams(query), nowOr(arrival)), [query, arrival]);
}

/** The date range and standard shared by every page. They live in the URL, so links keep them. */
export function useScope() {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const query = params.toString();

  const range = useRange(query);
  const standard = params.get("standard") ?? DEFAULT_STANDARD;

  const set = useCallback(
    (changes: Record<string, string | null>) => {
      const next = new URLSearchParams(query);
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) next.delete(key);
        else next.set(key, value);
      }
      router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
    },
    [pathname, query, router],
  );

  const href = useCallback(
    (path: string) => {
      const [base = "", own] = path.split("?");
      if (base === "/world") return path; // it is public, and has neither
      const next = new URLSearchParams(own);
      const current = new URLSearchParams(query);
      for (const key of KEYS) {
        const value = current.get(key);
        if (value && !next.has(key)) next.set(key, value);
      }
      return next.size ? `${base}?${next}` : base;
    },
    [query],
  );

  return { range, standard, set, href, params };
}
