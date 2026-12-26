/** Sentences about a number: what it rests on, and how well such numbers did in the tests. */
import { plural } from "@/lib/format";
import type { Judged } from "./air";
import { ELSEWHERE, regionOf, type Tested } from "./judge";
import type { Spot } from "./geo";

/**
 * What the number rests on, for the line below it. `there` is how many live sensors are near, or
 * undefined when nobody could tell.
 */
export function basisOf(
  { kind, used }: Pick<Judged, "kind" | "used">,
  there: number | undefined,
): string {
  if (kind === "model") {
    const estimate = "This is an estimate by the air model";
    if (there === undefined) return estimate;
    if (!there) return `Nobody near here shares live readings. ${estimate}`;
    const few =
      there === 1 ? "The only live sensor near here has" : "The live sensors near here have";
    return `${few} too few hours of readings to count. ${estimate}`;
  }
  const nearest = (one: string) =>
    used.length === 1 ? `the nearest ${one}` : `the ${used.length} nearest ${one}s`;
  return {
    monitors: `Measured by ${nearest("official monitor")}`,
    both: `From ${nearest("low-cost sensor")} and the air model`,
    sensors: `From ${nearest("low-cost sensor")}`,
  }[kind];
}

/** Where such numbers were tested, to go after "in 12 cities". */
export function testedWhere(spot: Spot, tested: { region: string }): string {
  const own = regionOf(spot);
  if (tested.region === "Dirty air") return "on days with air as dirty as this";
  if (tested.region === own && own !== ELSEWHERE) return `in ${own}`;
  if (own === ELSEWHERE) return "in the parts of the world with few monitors, such as this one";
  return `outside ${own}, where too few could be tested`;
}

export const inTests = (spot: Spot, tested: Tested & { region: string }) =>
  `We tested this in ${plural(tested.cities, "city", "cities")} ${testedWhere(spot, tested)}, ` +
  `against ${plural(tested.monitors, "official monitor")} it hadn’t seen. ` +
  `The range held on ${Math.round(tested.within * 100)}% of the days.`;

/** Long names of sensors don't fit over their columns. */
export const shorten = (name: string, most = 24) =>
  name.length > most ? `${name.slice(0, most - 1).trimEnd()}…` : name;

/** Kilometres as people say them: "300 m", "1.2 km", "380 km". */
export const distance = (km: number) =>
  km < 0.95
    ? `${Math.max(Math.round(km * 10) * 100, 100)} m`
    : `${km < 10 ? Math.round(km * 10) / 10 : Math.round(km).toLocaleString("en")} km`;
