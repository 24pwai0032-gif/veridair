import list from "./cities.json";
import countries from "./countries.json";
import { kmAround, type Spot } from "./geo";

/** A place by its number in GeoNames, which is also in its link. */
export type Place = Spot & { id: number; name: string; country: string; region?: string };
export type City = Place & { big: boolean; rank: number };

/** The world's cities from the largest down (scripts/world.py cities). */
export const CITIES: City[] = (list as [number, string, string, number, number, number][]).map(
  ([id, name, country, lat, lon, big], rank) => ({ id, name, country, lat, lon, big: !!big, rank }),
);
const byId = new Map(CITIES.map((city) => [city.id, city]));

export const cityOf = (id: number) => byId.get(id);
/** Where the page starts: Peshawar. */
export const FIRST = byId.get(1168197)!;

/** Letters without accents, in lower case, so that "Bogota" finds Bogotá. */
export const plain = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Only the number counts. The name is there for people. */
export const linkTo = ({ id, name }: Pick<Place, "id" | "name">) => {
  const words = plain(name).replace(/[^a-z0-9]+/g, "-");
  return `/world/${[words.replace(/^-|-$/g, ""), id].filter(Boolean).join("-")}`;
};
/** The number in a link, or null for a link that has none. */
export function idIn(part: string | undefined): number | null {
  const digits = /(?:^|-)(\d{1,9})$/.exec(part ?? "")?.[1];
  return digits ? Number(digits) : null;
}

export const countryName = (code: string) =>
  (countries as Record<string, string | undefined>)[code] ?? code;

export const nearestCity = (spot: Spot) =>
  CITIES.reduce((best, city) => (kmAround(city, spot) < kmAround(best, spot) ? city : best));
/** The big cities around a place, for whoever hasn't typed anything yet. */
export const bigNear = (spot: Spot, most: number) =>
  CITIES.filter((city) => city.big)
    .map((city) => ({ city, km: kmAround(city, spot) }))
    .filter(({ km }) => km > 5)
    .sort((a, b) => a.km - b.km)
    .slice(0, most)
    .map(({ city }) => city);

/** Whether a text has letters that the names above don't have, such as Urdu or Chinese ones. */
export const inOtherLetters = (text: string) =>
  /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(text);
/** What the cities are called in other alphabets. It is large, so only a search in one loads it. */
export const otherNames = async () => (await import("./names.json")).default;

const NAMES = CITIES.map((city) => plain(city.name));
const COUNTRIES = CITIES.map((city) => plain(countryName(city.country)));
/**
 * Cities by the start of one of the words in their name. The first word counts more, then size. The
 * largest cities of a country come after those, for whoever types its name.
 */
export function findCities(text: string, most = 8, names = NAMES): City[] {
  const wanted = plain(text);
  if (!wanted) return [];
  const starts = (name = "") => ` ${name}`.indexOf(` ${wanted}`);
  const order = CITIES.map((_, i) => {
    const at = starts(names[i]);
    return at === 0 ? 0 : at > 0 ? 1 : starts(COUNTRIES[i]) >= 0 ? 2 : 3;
  });
  return [0, 1, 2].flatMap((rank) => CITIES.filter((_, i) => order[i] === rank)).slice(0, most);
}
