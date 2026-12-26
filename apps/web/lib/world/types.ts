/**
 * What the page about the world gets from its own server (ADR-014). The two routes in app/api/world
 * and the page both use these types, so neither side can change alone.
 */

/** `GET /api/world/now`: who measures PM2.5 where, all over the world. */
export type WorldNow = {
  /** When this was put together. */
  at: string;
  /** Live sensors, and how many of them are official monitors. */
  sensors: number;
  official: number;
  /** Squares of 0.1 degrees with sensors in them. The PM2.5 is the median of the official monitors
   *  there or, without any, of the sensors, as they report it. */
  lights: [lon: number, lat: number, sensors: number, official: number, pm25: number][];
  /** For each city of cities.json, in the same order: what there is within 25 km of it. */
  cities: [sensors: number, official: number, pm25: number | null][];
};

export type LiveSensor = {
  id: number;
  name: string;
  lat: number;
  lon: number;
  /** Distance to the middle of the place. */
  km: number;
  official: boolean;
  /** The network it belongs to, such as AirGradient or OpenAQ. */
  network: string;
  /** PM2.5 in µg/m³ as the sensor reports it, and when. */
  latest: number;
  measured_at: string;
  /** Only for sensors with `hours`: who runs it, and on what terms its data may be used. */
  owner?: string;
  licence?: string;
  /** Averages for each hour from `PlaceAir.start` on. Null where nothing was measured. */
  hours?: (number | null)[];
};

/** `GET /api/world/place?lat=34.01&lon=71.58`: every live sensor within 25 km. */
export type PlaceAir = {
  at: string;
  /** The first hour of every `hours`. The last one is the hour before `at`. */
  start: string;
  /** Nearest first, and 60 at most. */
  sensors: LiveSensor[];
  /** How many there are in all. */
  found: number;
};

/** What both routes answer when something is wrong, with status 400, 502 or 503. */
export type Problem = { detail: string };
