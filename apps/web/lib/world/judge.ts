import learned from "./evidence.json";
import type { Spot } from "./geo";

/** What a number rests on: official monitors, low-cost sensors with the air model, or only one. */
export type Kind = "monitors" | "both" | "sensors" | "model";
/** What the evidence says, in µg/m³. `sensor_community` is the share of sensors from there. */
export type Evidence = {
  monitors?: number;
  sensors?: number;
  model?: number;
  sensor_community?: number;
  count?: number;
};
export type Range = { low: number; value: number; high: number };
/** How a formula did in cities it hadn't seen (packages/veridair_ml, evidence.py). */
export type Tested = {
  cities: number;
  monitors: number;
  days: number;
  within: number;
  error: number;
  raw_error: number;
  width: number;
};
type Formula = Record<"low" | "middle" | "high" | "margin", Record<string, number>> & {
  tested: Record<string, Tested>;
};

const FORMULAS = learned.formulas as unknown as Record<Kind, Formula>;
const DIRTY_AIR = "Dirty air";
export const ELSEWHERE = "Elsewhere";
/** The study behind the formulas. */
export const STUDY = {
  start: learned.start,
  end: learned.end,
  monitors: learned.monitors,
  days: learned.days,
};

/** The first of the study's boxes that holds the place. */
export function regionOf({ lat, lon }: Spot): string {
  const box = (learned.regions as [string, number, number, number, number][]).find(
    ([, south, north, west, east]) => south <= lat && lat < north && west <= lon && lon < east,
  );
  return box?.[0] ?? ELSEWHERE;
}

/** How dirty the air seems, which decides the part of a formula that counts. */
const levelOf = (kind: Kind, evidence: Evidence) =>
  (kind === "monitors"
    ? evidence.monitors
    : kind === "model"
      ? evidence.model
      : evidence.sensors) ?? 0;

/** The region whose cities a formula was tested in. Too few of them are judged with the rest. */
const regionFor = (kind: Kind, spot: Spot) => {
  const region = regionOf(spot);
  return region in FORMULAS[kind].margin ? region : ELSEWHERE;
};

/**
 * What an official monitor would read, and the range it would be in nine times out of ten. This is
 * `judge` of evidence.py, and evidence.cases.json holds examples that both must agree on.
 */
export function judge(kind: Kind, spot: Spot, evidence: Evidence): Range {
  const { low, middle, high, margin } = FORMULAS[kind];
  const { offset, dirty, most } = learned;
  const log = (value = 0) => Math.log(value + offset);
  const region = regionFor(kind, spot);
  const level = levelOf(kind, evidence);
  const [sensors, model] = [log(evidence.sensors), log(evidence.model)];
  const columns: Record<string, number> = {
    monitors: log(evidence.monitors),
    sensors,
    model,
    sensor_community: evidence.sensor_community ?? 0,
    single: evidence.count === 1 ? 1 : 0,
    gap: Math.abs(sensors - model),
    [region]: Math.max(Math.log(dirty + offset) - log(level), 0),
  };
  const sum = (part: Record<string, number>) =>
    Object.entries(columns).reduce((all, [name, value]) => all + (part[name] ?? 0) * value, 0);
  const spare = margin[level < dirty ? region : DIRTY_AIR]!;
  const back = (logged: number) => Math.min(Math.max(Math.exp(logged) - offset, 0), most);
  const value = kind === "monitors" ? level : back(sum(middle));
  return {
    value,
    low: Math.min(back(sum(low) - spare), value),
    high: Math.max(back(sum(high) + spare), value),
  };
}

/** The test that says how far such a number can be trusted, and where it was made. */
export function testOf(kind: Kind, spot: Spot, evidence: Evidence): Tested & { region: string } {
  const region = levelOf(kind, evidence) < learned.dirty ? regionFor(kind, spot) : DIRTY_AIR;
  return { ...FORMULAS[kind].tested[region]!, region };
}
/** How numbers of every kind did where the air is about as dirty as this evidence says. */
export function testsLike(kind: Kind, spot: Spot, evidence: Evidence) {
  const level = levelOf(kind, evidence);
  const alike = { monitors: level, sensors: level, model: level };
  const test = (other: Kind) => testOf(other, spot, alike);
  return {
    monitors: test("monitors"),
    both: test("both"),
    sensors: test("sensors"),
    model: test("model"),
  };
}
/** How wide a typical range is with each kind of evidence in a place's region. */
export const widthOf = (kind: Kind, spot: Spot) =>
  FORMULAS[kind].tested[regionFor(kind, spot)]!.width;
