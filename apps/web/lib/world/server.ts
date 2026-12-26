/** Reads AirGradient's open map for the page about the world. It only runs on the server. */
import { CITIES } from "./places";
import { kmBetween, type Spot } from "./geo";
import type { LiveSensor, PlaceAir, WorldNow } from "./types";

const MAP = "https://map-data.airgradient.com/map/api/v1";
export const HOUR = 3_600_000;
/** What lies around a place, in kilometres. The formulas were learned with the same distance. */
const AROUND = 25;
const LISTED = 60;
/** How many of the nearest are asked for their hours: as many as the formulas use. */
const NEAREST = { official: 3, sensors: 6 };
const DAYS = 8;
/** How long an answer waits for the names of the sensors' owners, in milliseconds. */
const OWNERS = 2500;
/** Averages of this much are faults. The study left them out too. */
const FAULT = 1000;

/** Something the visitor should read, with the status it goes with. */
export class Trouble extends Error {
  constructor(
    readonly status: 400 | 502 | 503,
    message: string,
  ) {
    super(message);
  }
}

/** At most `most` pieces of work at once. The others wait, and too many of them are refused. */
export function inTurn(most: number, waiting: number) {
  let running = 0;
  const line: (() => void)[] = [];
  return async function <T>(work: () => Promise<T>): Promise<T> {
    if (running < most) running++;
    else if (line.length < waiting) await new Promise<void>((go) => line.push(go));
    else throw new Trouble(503, "Too many people are asking right now. Try again in a minute.");
    try {
      return await work();
    } finally {
      const next = line.shift();
      if (next) next();
      else running--;
    }
  };
}

type Kept<T> = { at: number; value?: T; pending?: Promise<T> };
/**
 * Keeps answers. A young one is used again, and an older one too while a new one is on its way. For
 * a still older one the caller waits, but no longer than `patience`. The work goes on after that,
 * so on a slow connection the next try finds it done. An old answer is better than none.
 */
export function keep<T>(age: { young: number; old: number }, patience: number, most: number) {
  const all = new Map<string, Kept<T>>();
  return async (key: string, load: () => Promise<T>): Promise<T> => {
    const kept: Kept<T> = all.get(key) ?? { at: 0 };
    const now = Date.now();
    if (kept.value !== undefined && now - kept.at < age.young) return kept.value;
    if (!kept.pending) {
      kept.pending = load().then(
        (value) => {
          Object.assign(kept, { at: Date.now(), value, pending: undefined });
          return value;
        },
        (error: unknown) => {
          kept.pending = undefined;
          if (kept.value === undefined) all.delete(key);
          throw error;
        },
      );
      all.delete(key); // the newest go to the end
      all.set(key, kept);
      if (all.size > most) all.delete(all.keys().next().value!);
    }
    if (kept.value !== undefined && now - kept.at < age.old) {
      kept.pending.catch(() => {}); // the old answer has to do
      return kept.value;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, refuse) => {
      timer = setTimeout(
        () => refuse(new Trouble(503, "The map of sensors is slow right now. Try again soon.")),
        patience,
      );
    });
    try {
      return await Promise.race([kept.pending, late]);
    } catch (error) {
      if (kept.value !== undefined) return kept.value;
      throw error;
    } finally {
      clearTimeout(timer);
      kept.pending?.catch(() => {});
    }
  };
}

const turn = inTurn(4, 80);
/** For what may come late, so that it never holds up the readings. */
const aside = inTurn(2, 200);

const unreachable = () => new Trouble(502, "The map of sensors can’t be reached right now.");

async function ask<T>(
  path: string,
  params: Record<string, string | number>,
  limit: number,
  line = turn,
) {
  const query = Object.entries(params).map(([key, value]) => [key, String(value)]);
  const url = `${MAP}/${path}?${new URLSearchParams(query)}`;
  return line(async () => {
    for (let tries = 0; tries < 2; tries++) {
      if (tries) await new Promise((done) => setTimeout(done, 1200));
      try {
        const answer = await fetch(url, { signal: AbortSignal.timeout(limit), cache: "no-store" });
        if (answer.ok) return (await answer.json()) as T;
        if (answer.status < 500 && answer.status !== 429) break; // it won't change its mind
      } catch (error) {
        if (error instanceof Error && error.name === "TimeoutError") break;
      }
    }
    throw unreachable();
  });
}

type Row = {
  locationId: number;
  locationName: string | null;
  latitude: number;
  longitude: number;
  sensorType: string;
  pm25: number | null;
  measuredAt: string;
  dataSource: string;
};
const official = (row: Row) => row.sensorType === "Reference";
/** Live, and with a value that can be true. */
const sound = (row: Row, now: number) =>
  row.pm25 !== null &&
  row.pm25 >= 0 &&
  row.pm25 < FAULT &&
  now - Date.parse(row.measuredAt) < 12 * HOUR;

async function area([west, south, east, north]: number[], limit: number): Promise<Row[]> {
  const box = { xmin: west!, ymin: south!, xmax: east!, ymax: north! };
  const { data } = await ask<{ data: Row[] }>(
    "measurements/current/area",
    { measure: "pm25", ...box, zoom: 12 },
    limit,
  );
  const now = Date.now();
  return data.filter((row) => sound(row, now));
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
}
const tenth = (value: number) => Math.round(value * 10) / 10;

/** The official monitors' median or, where there are none, that of all sensors. */
function summary(rows: Row[]): [sensors: number, official: number, pm25: number | null] {
  const best = rows.filter(official);
  const values = (best.length ? best : rows).map((row) => row.pm25!);
  return [rows.length, best.length, values.length ? tenth(median(values)) : null];
}

/** Everybody who measures, put together for the globe and for the table of cities. */
export function gather(rows: Row[], at = new Date()): WorldNow {
  const squares = new Map<string, Row[]>();
  const degrees = new Map<string, Row[]>();
  const add = (map: Map<string, Row[]>, key: string, row: Row) => {
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  };
  for (const row of rows) {
    add(squares, `${tenth(row.longitude)},${tenth(row.latitude)}`, row);
    add(degrees, `${Math.floor(row.longitude)},${Math.floor(row.latitude)}`, row);
  }
  const around = (spot: Spot) => {
    const found: Row[] = [];
    // 25 km are more than a degree of longitude only beyond 77° north, where no city is.
    for (let x = -1; x <= 1; x++)
      for (let y = -1; y <= 1; y++)
        for (const row of degrees.get(`${Math.floor(spot.lon) + x},${Math.floor(spot.lat) + y}`) ??
          [])
          if (kmBetween(spot, { lat: row.latitude, lon: row.longitude }) <= AROUND) found.push(row);
    return found;
  };
  return {
    at: at.toISOString(),
    sensors: rows.length,
    official: rows.filter(official).length,
    lights: [...squares].map(([key, list]) => {
      const [lon, lat] = key.split(",").map(Number) as [number, number];
      const [sensors, best, pm25] = summary(list);
      return [lon, lat, sensors, best, pm25!];
    }),
    cities: CITIES.map((city) => summary(around(city))),
  };
}

const worlds = keep<WorldNow>({ young: 10 * 60_000, old: 40 * 60_000 }, 45_000, 1);
/** One request for the whole world. Its 3 MB come uncompressed, so four at once are no faster. */
export const worldNow = () =>
  worlds("", async () => gather(await area([-180, -90, 180, 90], 150_000)));

/** Hour by hour from `start`. The map names an official monitor's hours by their end (ADR-012). */
export function hourly(
  data: { timebucket: string; value: number | null }[],
  { start, count, late }: { start: number; count: number; late: boolean },
): (number | null)[] {
  const hours: (number | null)[] = Array.from({ length: count }, () => null);
  for (const { timebucket, value } of data) {
    const i = Math.round((Date.parse(timebucket) - start) / HOUR) - (late ? 1 : 0);
    const least = late ? Number.MIN_VALUE : 0; // an official zero is a gap
    if (value !== null && value >= least && value < FAULT && i >= 0 && i < count)
      hours[i] = tenth(value);
  }
  return hours;
}

type Known = { ownerName: string | null; provider: string | null; licenses: string[] | null };
const owners = keep<Known>({ young: 86_400_000, old: 7 * 86_400_000 }, 20_000, 3000);
/** Sensor.Community and Atmy name nobody, so only the others are asked for. */
const ownerOf = (row: Row): Promise<Known | null> =>
  ["AirGradient", "OpenAQ"].includes(row.dataSource)
    ? owners(`${row.locationId}`, () =>
        ask<Known>(`locations/${row.locationId}`, {}, 12_000, aside),
      ).catch(() => null)
    : Promise.resolve(null);

/** What has come after some time. It goes on in the background, for the next time. */
const within = <T>(ms: number, work: Promise<T>): Promise<T | null> =>
  Promise.race([work, new Promise<null>((done) => setTimeout(() => done(null), ms))]);

type Hours = (number | null)[];
/** Whether the last day counts: three quarters of its hours are there, as lib/world/air.ts asks. */
const wholeDay = (hours: Hours | undefined) =>
  (hours ?? []).slice(-24).filter((value) => value !== null).length >= 18;

/**
 * Whom to ask instead of those with gaps in their last day, so that enough of them count. When
 * every sensor of a network has a gap, the network itself had one, and its others won't help.
 */
export function insteadOf<T extends { network: string }>(
  nearest: T[],
  asked: Map<T, Hours | undefined>,
  want: number,
): T[] {
  const known = nearest.filter((one) => asked.has(one));
  const whole = known.filter((one) => wholeDay(asked.get(one)));
  const works = new Set(whole.map(({ network }) => network));
  const fails = new Set(known.map(({ network }) => network).filter((name) => !works.has(name)));
  return nearest
    .filter((one) => !asked.has(one) && !fails.has(one.network))
    .slice(0, Math.max(want - whole.length, 0));
}

async function around(spot: Spot): Promise<PlaceAir> {
  const [high, wide] = [AROUND / 110.9, AROUND / (111.32 * Math.cos((spot.lat * Math.PI) / 180))];
  const [west, east] = [Math.max(spot.lon - wide, -180), Math.min(spot.lon + wide, 180)];
  const box = [west, spot.lat - high, east, spot.lat + high];
  const near = (await area(box, 20_000))
    .map((row) => ({
      row,
      network: row.dataSource,
      km: kmBetween(spot, { lat: row.latitude, lon: row.longitude }),
    }))
    .filter(({ km }) => km <= AROUND)
    .sort((a, b) => a.km - b.km);
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  const count = DAYS * 24 + 1;
  const start = now - count * HOUR;

  const hours = new Map<(typeof near)[number], Hours | undefined>();
  const readHours = (some: typeof near) =>
    Promise.all(
      some.map(async (one) => {
        const { data } = await ask<{ data: { timebucket: string; value: number | null }[] }>(
          `locations/${one.row.locationId}/measures/history`,
          {
            measure: "pm25",
            start: new Date(start).toISOString(),
            end: new Date(now + HOUR).toISOString(),
            bucketSize: "1h",
          },
          20_000,
        ).catch(() => ({ data: undefined })); // one without its past is better than no answer
        hours.set(one, data && hourly(data, { start, count, late: official(one.row) }));
      }),
    );
  const best = near.filter(({ row }) => official(row));
  const cheap = near.filter(({ row }) => !official(row));
  const first = [...best.slice(0, NEAREST.official), ...cheap.slice(0, NEAREST.sensors)];
  const names = new Map(first.map((one) => [one, ownerOf(one.row)]));
  await readHours(first);
  if (first.length && ![...hours.values()].some(Boolean)) throw unreachable();
  const others = [
    ...insteadOf(best, hours, NEAREST.official),
    ...insteadOf(cheap, hours, NEAREST.sensors),
  ];
  for (const one of others) names.set(one, ownerOf(one.row));
  await readHours(others);
  const known = new Map(
    await Promise.all(
      [...names].map(async ([one, name]) => [one, await within(OWNERS, name)] as const),
    ),
  );
  const listed = [...hours.keys(), ...near.filter((one) => !hours.has(one))].slice(0, LISTED);
  const sensors = listed.map((one): LiveSensor => {
    const { row, km, network } = one;
    const owner = known.get(one);
    return {
      id: row.locationId,
      name: row.locationName?.trim() || "Unnamed sensor",
      lat: row.latitude,
      lon: row.longitude,
      km: Math.round(km * 10) / 10,
      official: official(row),
      network,
      latest: row.pm25!,
      measured_at: row.measuredAt,
      owner: owner?.ownerName ?? (official(row) ? owner?.provider : undefined) ?? undefined,
      licence: owner?.licenses?.join("; ") || undefined,
      hours: hours.get(one),
    };
  });
  return {
    at: new Date().toISOString(),
    start: new Date(start).toISOString(),
    sensors: sensors.sort((a, b) => a.km - b.km),
    found: near.length,
  };
}

const places = keep<PlaceAir>({ young: 5 * 60_000, old: 20 * 60_000 }, 40_000, 200);
/** What is measured around a place. Rounded to 0.01 degrees, so that neighbours share an answer. */
export function placeAir(params: URLSearchParams): Promise<PlaceAir> {
  const [lat, lon] = ["lat", "lon"].map((name) => {
    const text = params.get(name);
    return text && /^-?\d{1,3}(\.\d+)?$/.test(text) ? Number(text) : NaN;
  }) as [number, number];
  if (!(Math.abs(lat) <= 85 && Math.abs(lon) <= 180))
    throw new Trouble(400, "Give lat and lon in degrees, such as lat=34.01&lon=71.58.");
  const spot = { lat: Number(lat.toFixed(2)), lon: Number(lon.toFixed(2)) };
  return places(`${spot.lat},${spot.lon}`, () => around(spot));
}

/**
 * The answer of a route. The content delivery network keeps a good one for `fresh` seconds, and
 * after that hands it out while it fetches the next. It never keeps a failure.
 */
export async function respond(load: () => Promise<unknown>, fresh: number, stale: number) {
  try {
    return Response.json(await load(), {
      headers: {
        "Cache-Control": `public, max-age=60, s-maxage=${fresh}, stale-while-revalidate=${stale}`,
      },
    });
  } catch (error) {
    const known = error instanceof Trouble;
    if (!known) console.error("The world page's server part failed", error);
    return Response.json(
      { detail: known ? error.message : "Something went wrong. Try again in a minute." },
      { status: known ? error.status : 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
