import { queryOptions, type QueryKey } from "@tanstack/react-query";
import { api, unwrap, type Schemas } from "./api/client";
import type { paths } from "./api/schema";
import type { Range } from "./scope";

export type Sensor = Schemas["SensorOut"];
export type Site = Schemas["SiteOut"];
export type Series = Schemas["SeriesOut"];
export type Calibration = Awaited<ReturnType<typeof getCalibrations>>[number];
export type DriftEvent = Schemas["DriftEventOut"];
export type Compliance = Schemas["ComplianceOut"];
export type ClassifierRun = Schemas["ClassifierRunOut"];
export type Standard = Schemas["StandardOut"];
export type Report = Schemas["ReportOut"];
export type Advice = paths["/v1/public/advice"]["get"]["parameters"]["query"];
export type Me = Schemas["MeOut"];
export type Nearby = Schemas["NearbyOut"];

const HOUR = 3_600_000;

type Dates = { from: string; to: string };
const datesOf = ({ from, to }: Range): Dates => ({ from, to });

/**
 * New readings move a range on, which is a new question with a new key. The old answer stays on
 * screen until the new one is here. Dates come last in the key, and a longer range starts afresh.
 */
export function whenMoved(key: QueryKey) {
  const shape = (k: QueryKey) => {
    const { from, to } = k.at(-1) as Dates;
    return JSON.stringify([...k.slice(0, -1), Date.parse(to) - Date.parse(from)]);
  };
  return <T>(old: T | undefined, asked?: { queryKey: QueryKey }) =>
    asked && shape(asked.queryKey) === shape(key) ? old : undefined;
}

const getCalibrations = (sensorId: string) =>
  unwrap(
    api.GET("/v1/sensors/{sensor_id}/calibrations", { params: { path: { sensor_id: sensorId } } }),
  );

export const q = {
  me: () =>
    queryOptions({
      queryKey: ["me"],
      queryFn: () => unwrap(api.GET("/v1/me")),
      staleTime: 5 * 60_000,
      retry: false,
    }),
  standards: () =>
    queryOptions({
      queryKey: ["standards"],
      queryFn: () => unwrap(api.GET("/v1/standards")),
      staleTime: HOUR,
    }),
  overview: (standard: string) =>
    queryOptions({
      queryKey: ["overview", standard],
      queryFn: () => unwrap(api.GET("/v1/overview", { params: { query: { standard } } })),
    }),
  trends: () =>
    queryOptions({
      queryKey: ["trends"],
      queryFn: () => unwrap(api.GET("/v1/trends", { params: { query: { days: 7 } } })),
    }),
  sites: () => queryOptions({ queryKey: ["sites"], queryFn: () => unwrap(api.GET("/v1/sites")) }),
  sensors: (standard: string) =>
    queryOptions({
      queryKey: ["sensors", standard],
      queryFn: () => unwrap(api.GET("/v1/sensors", { params: { query: { standard } } })),
    }),
  sensor: (id: string, standard: string) =>
    queryOptions({
      queryKey: ["sensor", id, standard],
      queryFn: () =>
        unwrap(
          api.GET("/v1/sensors/{sensor_id}", {
            params: { path: { sensor_id: id }, query: { standard } },
          }),
        ),
    }),
  series: (id: string, range: Range, calibrated: boolean) =>
    queryOptions({
      queryKey: ["series", id, range.from, range.to, calibrated],
      queryFn: () =>
        unwrap(
          api.GET("/v1/sensors/{sensor_id}/series", {
            params: {
              path: { sensor_id: id },
              query: { from: range.from, to: range.to, calibrated },
            },
          }),
        ),
      placeholderData: (previous: Series | undefined) =>
        previous?.sensor_id === id ? previous : undefined,
    }),
  days: (id: string, range: Range, standard: string) => {
    const queryKey = ["days", id, standard, datesOf(range)] as const;
    return queryOptions({
      queryKey,
      queryFn: () =>
        unwrap(
          api.GET("/v1/sensors/{sensor_id}/days", {
            params: { path: { sensor_id: id }, query: { ...datesOf(range), standard } },
          }),
        ),
      placeholderData: whenMoved(queryKey),
    });
  },
  calibrations: (sensorId: string) =>
    queryOptions({
      queryKey: ["calibrations", sensorId],
      queryFn: () => getCalibrations(sensorId),
    }),
  error: (sensorId: string) =>
    queryOptions({
      queryKey: ["error", sensorId],
      queryFn: () =>
        unwrap(
          api.GET("/v1/sensors/{sensor_id}/error", { params: { path: { sensor_id: sensorId } } }),
        ),
    }),
  drift: (sensorId?: string) =>
    queryOptions({
      queryKey: ["drift", sensorId ?? "all"],
      queryFn: () =>
        unwrap(api.GET("/v1/drift", { params: { query: { sensor_id: sensorId ?? null } } })),
    }),
  compliance: (standard: string, range: Range) => {
    const queryKey = ["compliance", standard, datesOf(range)] as const;
    return queryOptions({
      queryKey,
      queryFn: () =>
        unwrap(api.GET("/v1/compliance", { params: { query: { standard, ...datesOf(range) } } })),
      placeholderData: whenMoved(queryKey),
    });
  },
  /** Sensors on AirGradient's open map around a place. */
  nearby: (place: string, radius_km: number) =>
    queryOptions({
      queryKey: ["nearby", place, radius_km],
      queryFn: () =>
        unwrap(
          api.GET("/v1/connectors/airgradient/nearby", {
            params: { query: { place, radius_km } },
          }),
        ),
      staleTime: 5 * 60_000,
      retry: false,
    }),
  classifierRuns: () =>
    queryOptions({
      queryKey: ["classifier"],
      queryFn: () => unwrap(api.GET("/v1/models/classifier")),
    }),
  threads: () =>
    queryOptions({
      queryKey: ["threads"],
      queryFn: () => unwrap(api.GET("/v1/agent/threads")),
    }),
  thread: (id: string) =>
    queryOptions({
      queryKey: ["thread", id],
      // openapi-fetch widens a chart's [time, value, low, high] to a plain list.
      queryFn: () =>
        unwrap(
          api.GET("/v1/agent/threads/{thread_id}", { params: { path: { thread_id: id } } }),
        ) as Promise<Schemas["ThreadDetail"]>,
    }),
  reports: () =>
    queryOptions({ queryKey: ["reports"], queryFn: () => unwrap(api.GET("/v1/reports")) }),
  advice: (ask: Advice) =>
    queryOptions({
      queryKey: ["advice", ask],
      queryFn: () => unwrap(api.GET("/v1/public/advice", { params: { query: ask } })),
      staleTime: HOUR,
      placeholderData: (old: Schemas["AdviceOut"] | undefined) => old,
      retry: false,
    }),
  apiKeys: () =>
    queryOptions({ queryKey: ["api-keys"], queryFn: () => unwrap(api.GET("/v1/api-keys")) }),
  publicStatus: (slug: string) =>
    queryOptions({
      queryKey: ["public", slug],
      queryFn: () => unwrap(api.GET("/v1/public/{slug}/status", { params: { path: { slug } } })),
      refetchInterval: 5 * 60_000,
      retry: 1,
    }),
};

/** Everything that changes when readings or calibrations do. */
export const DATA_KEYS = [
  "sensors",
  "sensor",
  "sites",
  "overview",
  "trends",
  "series",
  "days",
  "calibrations",
  "error",
  "drift",
  "compliance",
  "classifier",
];
