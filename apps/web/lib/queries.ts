import { queryOptions } from "@tanstack/react-query";
import { api, unwrap, type Schemas } from "./api/client";
import type { Range } from "./scope";

export type Sensor = Schemas["SensorOut"];
export type Site = Schemas["SiteOut"];
export type Series = Schemas["SeriesOut"];
export type Calibration = Awaited<ReturnType<typeof getCalibrations>>[number];
export type DriftEvent = Schemas["DriftEventOut"];
export type Compliance = Schemas["ComplianceOut"];
export type ClassifierRun = Schemas["ClassifierRunOut"];
export type Standard = Schemas["StandardOut"];
export type Me = Schemas["MeOut"];

const HOUR = 3_600_000;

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
  days: (id: string, range: Range, standard: string) =>
    queryOptions({
      queryKey: ["days", id, range.from, range.to, standard],
      queryFn: () =>
        unwrap(
          api.GET("/v1/sensors/{sensor_id}/days", {
            params: {
              path: { sensor_id: id },
              query: { from: range.from, to: range.to, standard },
            },
          }),
        ),
    }),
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
  compliance: (standard: string, range: Range) =>
    queryOptions({
      queryKey: ["compliance", standard, range.from, range.to],
      queryFn: () =>
        unwrap(
          api.GET("/v1/compliance", {
            params: { query: { standard, from: range.from, to: range.to } },
          }),
        ),
    }),
  classifierRuns: () =>
    queryOptions({
      queryKey: ["classifier"],
      queryFn: () => unwrap(api.GET("/v1/models/classifier")),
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
