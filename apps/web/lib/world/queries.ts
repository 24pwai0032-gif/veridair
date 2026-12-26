/** What the page about the world asks for: its own two routes, the air model and the place search. */
import { queryOptions } from "@tanstack/react-query";
import { ApiError } from "@/lib/api/client";
import { HOUR, type Modelled } from "./air";
import type { Spot } from "./geo";
import { inOtherLetters, otherNames, type Place } from "./places";
import type { PlaceAir, Problem, WorldNow } from "./types";

const MODEL = "https://air-quality-api.open-meteo.com/v1/air-quality";
const NAMES = "https://geocoding-api.open-meteo.com/v1";
const MINUTE = 60_000;

async function read<T>(who: string, url: string, init: RequestInit): Promise<T> {
  let answer: Response;
  try {
    answer = await fetch(url, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ApiError(0, `${who} can’t be reached. Check your connection.`);
  }
  if (answer.ok) return answer.json() as Promise<T>;
  const problem = (await answer.json().catch(() => null)) as Partial<Problem> | null;
  throw new ApiError(answer.status, problem?.detail ?? `${who} doesn’t answer right now.`);
}

/**
 * Our own routes hand out an old answer at once and fetch a newer one for the next visitor. So a
 * page that got an old one asks again a little later, and less and less often if that is no use.
 */
const again =
  (old: number, soon: number) =>
  ({ state }: { state: { data?: { at: string }; dataUpdateCount: number } }) =>
    state.data && Date.now() - Date.parse(state.data.at) > old
      ? Math.min(soon * 2 ** (state.dataUpdateCount - 1), old)
      : old;
/** A page that asks again wants more than what the browser has kept. */
const fresh = (data: unknown): RequestInit => ({ cache: data ? "no-cache" : "default" });

/** Two decimals are about a kilometre. The server rounds the same way. */
const near = ({ lat, lon }: Spot) => ({ lat: lat.toFixed(2), lon: lon.toFixed(2) });

type Found = {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  country_code?: string;
  admin1?: string;
  feature_code?: string;
  population?: number;
};
const placeFrom = (found: Found): Place => ({
  id: found.id,
  name: found.name,
  lat: found.latitude,
  lon: found.longitude,
  country: found.country_code ?? "",
  region: found.admin1,
});

/** The place search knows a name only in the language that it is asked for, so all likely ones are. */
const LANGUAGES: [letters: RegExp, languages: string[]][] = [
  [/\p{Script=Arabic}/u, ["ur", "ar", "fa"]],
  [/\p{Script=Cyrillic}/u, ["ru", "uk"]],
  [/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, ["zh", "ja"]],
  [/\p{Script=Hangul}/u, ["ko"]],
  [/\p{Script=Devanagari}/u, ["hi"]],
  [/\p{Script=Bengali}/u, ["bn"]],
  [/\p{Script=Thai}/u, ["th"]],
  [/\p{Script=Greek}/u, ["el"]],
  [/\p{Script=Hebrew}/u, ["he"]],
];
export const languagesOf = (text: string) =>
  LANGUAGES.find(([letters]) => letters.test(text))?.[1] ?? ["en"];
/** The place search takes no less. Two Chinese characters are a whole name, two Latin letters not. */
export const longEnough = (text: string) => text.length > (inOtherLetters(text) ? 1 : 2);

type Hours = {
  hourly: { time: number[]; pm2_5: (number | null)[] };
  timezone: string;
  utc_offset_seconds: number;
};
type Current = { current: { pm2_5: number | null } };

export const world = {
  /** Who measures where, all over the world. */
  now: () =>
    queryOptions({
      queryKey: ["world", "now"],
      queryFn: ({ signal, client, queryKey }) =>
        read<WorldNow>("The map of sensors", "/api/world/now", {
          signal,
          ...fresh(client.getQueryData(queryKey)),
        }),
      staleTime: 10 * MINUTE,
      refetchInterval: again(30 * MINUTE, 20_000),
    }),
  /** What is measured around a place. */
  air: (spot: Spot) =>
    queryOptions({
      queryKey: ["world", "air", near(spot)],
      queryFn: ({ signal, client, queryKey }) =>
        read<PlaceAir>(
          "The map of sensors",
          `/api/world/place?${new URLSearchParams(near(spot))}`,
          { signal, ...fresh(client.getQueryData(queryKey)) },
        ),
      staleTime: 5 * MINUTE,
      refetchInterval: again(10 * MINUTE, 8000),
    }),
  /** The air model's last eight days and next five, on the place's own clock. */
  model: (spot: Spot) =>
    queryOptions({
      queryKey: ["world", "model", near(spot)],
      queryFn: async ({ signal }): Promise<Modelled> => {
        const { lat, lon } = near(spot);
        const params = new URLSearchParams({
          latitude: lat,
          longitude: lon,
          hourly: "pm2_5",
          past_days: "8",
          forecast_days: "5",
          timezone: "auto",
          timeformat: "unixtime",
        });
        const { hourly, timezone, utc_offset_seconds } = await read<Hours>(
          "The air model",
          `${MODEL}?${params}`,
          { signal },
        );
        return {
          start: hourly.time[0]! * 1000,
          hours: hourly.pm2_5,
          zone: timezone,
          offset: utc_offset_seconds * 1000,
        };
      },
      staleTime: HOUR,
    }),
  /** The air model's value for this hour in several places, in the same order. */
  estimates: (spots: Spot[]) =>
    queryOptions({
      queryKey: ["world", "estimates", spots.map(near)],
      queryFn: async ({ signal }): Promise<(number | null)[]> => {
        const list = (key: "lat" | "lon") => spots.map((spot) => near(spot)[key]).join();
        const params = new URLSearchParams({
          latitude: list("lat"),
          longitude: list("lon"),
          current: "pm2_5",
        });
        const answer = await read<Current | Current[]>("The air model", `${MODEL}?${params}`, {
          signal,
        });
        return [answer].flat().map(({ current }) => current.pm2_5);
      },
      staleTime: HOUR,
      enabled: spots.length > 0,
    }),
  /** A place that isn't one of the cities that come with the app. */
  place: (id: number) =>
    queryOptions({
      queryKey: ["world", "place", id],
      queryFn: async ({ signal }) =>
        placeFrom(await read<Found>("The place search", `${NAMES}/get?id=${id}`, { signal })),
      staleTime: Infinity,
    }),
  /** What the cities are called in other alphabets. */
  names: () =>
    queryOptions({ queryKey: ["world", "names"], queryFn: otherNames, staleTime: Infinity }),
  /** Towns and villages by their name. */
  search: (text: string) =>
    queryOptions({
      queryKey: ["world", "search", text],
      queryFn: async ({ signal }): Promise<Place[]> => {
        const answers = await Promise.all(
          languagesOf(text).map((language) =>
            read<{ results?: Found[] }>(
              "The place search",
              `${NAMES}/search?${new URLSearchParams({ name: text, count: "12", language })}`,
              { signal },
            ),
          ),
        );
        const found = answers.flatMap(({ results = [] }) => results);
        // One answer comes in a good order already.
        if (answers.length > 1) found.sort((a, b) => (b.population ?? 0) - (a.population ?? 0));
        const towns = found
          .filter((one) => one.feature_code?.startsWith("PPL") && Math.abs(one.latitude) < 80)
          .map(placeFrom);
        // Nobody could tell places apart that are called the same in the same region.
        const known = new Set<string>();
        return towns.filter(({ name, region, country }) => {
          const key = [name, region, country].join();
          return !known.has(key) && known.add(key);
        });
      },
      staleTime: Infinity,
      enabled: longEnough(text),
    }),
};
