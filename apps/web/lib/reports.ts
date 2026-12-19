import type { Schemas } from "./api/client";

export type Language = Schemas["ReportIn"]["language"] & string;

export const LANGUAGES: Record<Language, string> = {
  en: "English",
  ur: "اردو",
  ar: "العربية",
  es: "Español",
};
export const isRtl = (language: string) => language === "ur" || language === "ar";

const iso = (date: Date) => date.toISOString().slice(0, 10);

/** The last twelve months, newest first. The current one ends today. */
export function months(now = new Date()) {
  return Array.from({ length: 12 }, (_, back) => {
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    const name = first.toLocaleDateString("en-GB", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
    return {
      start: iso(first),
      end: iso(last < now ? last : now),
      label: back ? name : `${name}, so far`,
    };
  });
}

/** "November 2026" for a whole month, otherwise both dates. */
export function periodName(start: string, end: string) {
  const first = new Date(start);
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
  if (start.endsWith("-01") && iso(last) === end)
    return first.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  return `${start} to ${end}`;
}
