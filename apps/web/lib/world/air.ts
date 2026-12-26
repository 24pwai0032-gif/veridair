/** From live sensors and the air model to a number, its range, and what they rest on. */
import { type Category, categoryOf } from "./bands";
import { kmBetween, type Spot } from "./geo";
import { type Evidence, judge, type Kind, type Range } from "./judge";
import type { LiveSensor, PlaceAir } from "./types";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** An average needs three quarters of its hours, the rule that official averages follow too. */
const ENOUGH = 0.75;
/** As many of the nearest as the formulas were learned with. */
const NEAREST = { official: 3, sensors: 6 };

/** The air model's hours at a place, and the place's own clock. */
export type Modelled = {
  /** The first hour, in milliseconds. */
  start: number;
  hours: (number | null)[];
  zone: string;
  /** How far the place's clock is ahead of Greenwich, in milliseconds. */
  offset: number;
};

export type Judged = Range & {
  kind: Kind;
  category: Category;
  evidence: Evidence;
  /** The sensors that count, with their averages. */
  used: { sensor: LiveSensor; average: number }[];
  /** Low-cost sensors beside official monitors, which don't count but can be compared. */
  beside: number | null;
};

export const median = (values: number[]): number | null => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  if (!sorted.length) return null;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
};

/** The average between two moments, or null when too many of its hours are missing. */
export function averageOf(
  hours: (number | null)[] | undefined,
  start: number,
  from: number,
  to: number,
): number | null {
  const [first, last] = [(from - start) / HOUR, (to - start) / HOUR];
  const known = (hours ?? [])
    .slice(Math.max(Math.ceil(first), 0), Math.max(Math.floor(last), 0))
    .filter((value): value is number => value !== null);
  if (!known.length || known.length < ENOUGH * (last - first)) return null;
  return known.reduce((sum, value) => sum + value, 0) / known.length;
}

/** The best evidence for the time between two moments, and what follows from it. */
export function judgeTime(
  spot: Spot,
  air: PlaceAir | null | undefined,
  model: Modelled | null | undefined,
  from: number,
  to: number,
): Judged | null {
  const start = air ? Date.parse(air.start) : 0;
  const averages = (air?.sensors ?? []).flatMap((sensor) => {
    const average = averageOf(sensor.hours, start, from, to);
    return average === null ? [] : [{ sensor, average }];
  });
  const best = averages.filter(({ sensor }) => sensor.official).slice(0, NEAREST.official);
  const cheap = averages.filter(({ sensor }) => !sensor.official).slice(0, NEAREST.sensors);
  const evidence: Evidence = {};
  const set = (key: keyof Evidence, value: number | null) => {
    if (value !== null) evidence[key] = value;
  };
  set("monitors", median(best.map((one) => one.average)));
  set("sensors", median(cheap.map((one) => one.average)));
  set("model", model ? averageOf(model.hours, model.start, from, to) : null);
  if (cheap.length) {
    evidence.count = cheap.length;
    evidence.sensor_community =
      cheap.filter(({ sensor }) => sensor.network === "SensorCommunity").length / cheap.length;
  }
  const kind: Kind | null = best.length
    ? "monitors"
    : cheap.length
      ? evidence.model === undefined
        ? "sensors"
        : "both"
      : evidence.model === undefined
        ? null
        : "model";
  if (!kind) return null;
  const range = judge(kind, spot, evidence);
  return {
    ...range,
    kind,
    category: categoryOf(range.value),
    evidence,
    used: kind === "monitors" ? best : cheap,
    beside: kind === "monitors" ? (evidence.sensors ?? null) : null,
  };
}

/** The last 24 full hours. */
export function lastDay(spot: Spot, air?: PlaceAir | null, model?: Modelled | null, now?: number) {
  const to = Math.floor((air ? Date.parse(air.at) : (now ?? Date.now())) / HOUR) * HOUR;
  return judgeTime(spot, air, model, to - DAY, to);
}

export type Day = {
  /** The day where the place is, such as 2026-12-24. */
  date: string;
  /** Whether it is still to come, so that only the air model says anything. */
  coming: boolean;
  judged: Judged | null;
};

/**
 * The seven days before today and the four after it, by the place's own clock. Today isn't over, so
 * the last 24 hours stand for it.
 */
export function daysAround(
  spot: Spot,
  air: PlaceAir | null | undefined,
  model: Modelled | null | undefined,
  now: number,
): Day[] {
  // Without the place's clock, the sun's is close enough to tell the days apart.
  const offset = model?.offset ?? Math.round(spot.lon / 15) * HOUR;
  const today = Math.floor((now + offset) / DAY) * DAY - offset;
  return [-7, -6, -5, -4, -3, -2, -1, 1, 2, 3, 4].map((away) => {
    const from = today + away * DAY;
    const coming = away > 0;
    return {
      date: new Date(from + offset).toISOString().slice(0, 10),
      coming,
      judged: judgeTime(spot, coming ? null : air, model, from, from + DAY),
    };
  });
}

/**
 * The sensors whose columns get a label: the nearest, and then always the one that is furthest from
 * all the others. Further out than `reach` kilometres they would leave the picture.
 */
export function spreadOut<T extends Spot & { km: number }>(all: T[], most: number, reach = 12) {
  const left = all.filter(({ km }) => km < reach);
  const chosen = left.splice(0, 1);
  while (chosen.length < most && left.length) {
    const room = left.map((one) => Math.min(...chosen.map((other) => kmBetween(one, other))));
    const best = room.indexOf(Math.max(...room));
    if (room[best]! < 0.8) break; // the rest stand too close to one that has a label
    chosen.push(...left.splice(best, 1));
  }
  return chosen;
}

/** Whole numbers from 10 on: a corrected value isn't known any better than that. */
export const rough = (value: number) =>
  value >= 9.95 ? String(Math.round(value)) : (Math.round(value * 10) / 10).toString();
