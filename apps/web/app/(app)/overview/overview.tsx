"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  averageName,
  CategoryLabel,
  Reading,
  SensorState,
  Sparkline,
  useStandard,
} from "@/components/ui/air";
import {
  ButtonLink,
  Empty,
  Loaded,
  PageHeader,
  Panel,
  Skeleton,
  cx,
} from "@/components/ui/primitives";
import type { Schemas } from "@/lib/api/client";
import { ago, number, plural, POLLUTANTS, shortName, unitLabel } from "@/lib/format";
import { q, type Sensor } from "@/lib/queries";
import { useScope } from "@/lib/scope";

const NetworkMap = dynamic(() => import("@/components/map/network-map"), {
  ssr: false,
  loading: () => <Skeleton className="h-full w-full" />,
});

export function Overview() {
  const { standard, href } = useScope();
  const { chosen, indexCode } = useStandard();
  const overview = useQuery(q.overview(standard));
  const sensors = useQuery(q.sensors(indexCode));
  const sites = useQuery(q.sites());
  // One skeleton until every part is ready, so nothing on the page moves as it loads.
  const network = {
    data: sites.data && chosen ? sensors.data : undefined,
    error: sensors.error ?? sites.error,
    refetch: () => Promise.all([sensors.refetch(), sites.refetch()]),
  };

  return (
    <div className="grid gap-5">
      <PageHeader title="Overview" />
      <Loaded query={overview} skeleton={<Figures />}>
        {(data) => <Figures data={data} standard={chosen && shortName(chosen.name)} />}
      </Loaded>
      <Loaded query={network} skeleton={<Skeleton className="h-[470px]" />}>
        {(list) =>
          list.length === 0 ? (
            <Panel>
              <Empty
                title="No sensors yet"
                action={
                  <ButtonLink href={href("/network")} variant="primary" icon="upload">
                    Add your data
                  </ButtonLink>
                }
              >
                Upload a CSV of readings or link public OpenAQ stations, and your network appears
                here.
              </Empty>
            </Panel>
          ) : (
            <>
              <div className="grid gap-5 lg:grid-cols-12">
                <Panel title="Network" flush className="overflow-hidden lg:col-span-8">
                  <SiteMap sensors={list} />
                </Panel>
                <Panel title="Needs attention" flush className="lg:col-span-4">
                  <Attention sensors={list} />
                </Panel>
              </div>
              <Sites sensors={list} />
            </>
          )
        }
      </Loaded>
    </div>
  );
}

/** Counts up to the number once, then changes instantly. */
function useCountUp(target: number) {
  const [value, setValue] = useState(target);
  const ran = useRef(false);
  useEffect(() => {
    const instant = ran.current || matchMedia("(prefers-reduced-motion: reduce)").matches;
    ran.current = true;
    const started = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = instant ? 1 : Math.min((now - started) / 500, 1);
      setValue(target * (1 - (1 - t) ** 3));
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return value;
}

function Count({ value, digits = 0 }: { value: number; digits?: number }) {
  return <>{useCountUp(value).toFixed(digits)}</>;
}

function Figure({
  label,
  value,
  note,
  tone,
}: {
  label: string;
  value: ReactNode;
  note: ReactNode;
  tone?: string;
}) {
  return (
    <div className="bg-surface min-w-0 p-4">
      <dt className="text-muted text-xs">{label}</dt>
      <dd className={cx("num mt-1 text-2xl leading-10 font-medium", tone)}>{value}</dd>
      <dd className="text-muted truncate text-xs">{note}</dd>
    </div>
  );
}

function Figures({ data, standard }: { data?: Schemas["OverviewOut"]; standard?: string }) {
  const wait = <span className="skeleton inline-block h-8 w-16 align-middle" aria-hidden />;
  const offline = data ? data.sensors_total - data.sensors_online : 0;
  return (
    <dl className="bg-border grid gap-px overflow-hidden rounded-md border sm:grid-cols-2 xl:grid-cols-4">
      <Figure
        label="Sensors online"
        value={
          data ? (
            <>
              <Count value={data.sensors_online} />
              <span className="text-muted text-lg">/{data.sensors_total}</span>
            </>
          ) : (
            wait
          )
        }
        note={
          data
            ? offline
              ? `${plural(offline, "sensor")} silent for over 3 hours`
              : "All reporting"
            : "Checking"
        }
      />
      <Figure
        label="Drifting"
        value={data ? <Count value={data.sensors_drifting} /> : wait}
        tone={data?.sensors_drifting ? "text-danger" : undefined}
        note={
          data
            ? data.sensors_drifting
              ? "Error well above its calibration"
              : "No open alerts"
            : "Checking"
        }
      />
      <Figure
        label="Data completeness"
        value={
          data ? (
            data.completeness_pct == null ? (
              "–"
            ) : (
              <>
                <Count value={data.completeness_pct} digits={1} />%
              </>
            )
          ) : (
            wait
          )
        }
        note="Hours received, last 30 days"
      />
      <Figure
        label="Days over the limit"
        value={
          data ? (
            <>
              <Count value={data.exceedance_days} />
              {data.exceedance_days_low !== data.exceedance_days_high && (
                <span className="text-muted ml-2 text-base font-normal">
                  {data.exceedance_days_low}–{data.exceedance_days_high}
                </span>
              )}
            </>
          ) : (
            wait
          )
        }
        note={
          data?.exceedance_days_uncalibrated
            ? `${data.exceedance_days_uncalibrated} from uncalibrated sensors`
            : `All sites, last 30 days${standard ? `, ${standard}` : ""}`
        }
      />
    </dl>
  );
}

/** One entry per site: its worst current category, as official indexes report it. */
function useSites(sensors: Sensor[]) {
  const sites = useQuery(q.sites());
  const { categories } = useStandard();
  return useMemo(() => {
    const rank = (s: Sensor) => (s.category ? (categories.get(s.category)?.rank ?? -1) : -1);
    return (sites.data ?? []).map((site) => {
      const here = sensors.filter((s) => s.site_id === site.id && s.status !== "retired");
      // Between equals, prefer the sensor whose value can be trusted most.
      const trust = (s: Sensor) => (s.is_reference ? 2 : s.calibration_id ? 1 : 0);
      const worst = [...here].sort((a, b) => rank(b) - rank(a) || trust(b) - trust(a))[0];
      return { site, sensors: here, worst, drifting: here.some((s) => s.drifting) };
    });
  }, [sites.data, sensors, categories]);
}

function SiteMap({ sensors }: { sensors: Sensor[] }) {
  const sites = useSites(sensors);
  const { categories } = useStandard();
  const { href } = useScope();
  const router = useRouter();
  const points = useMemo(
    () =>
      sites.map(({ site, worst, drifting }) => {
        const category = worst?.category ? categories.get(worst.category) : undefined;
        return {
          id: worst?.id ?? "",
          name: site.name,
          lat: site.lat,
          lon: site.lon,
          color: category?.color ?? null,
          label: `${category?.label ?? "no current category"}${drifting ? ", a sensor is drifting" : ""}`,
          alert: drifting,
        };
      }),
    [sites, categories],
  );
  return (
    <>
      {/* The height is set here, so the page doesn't move when the map's code arrives. */}
      <div className="h-72 md:h-[380px]">
        <NetworkMap points={points} onSelect={(id) => id && router.push(href(`/sensors/${id}`))} />
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 border-t px-4 py-2.5 text-xs">
        {[...categories.values()].slice(0, 6).map((c) => (
          <li key={c.code}>
            <CategoryLabel code={c.code} />
          </li>
        ))}
      </ul>
    </>
  );
}

function Attention({ sensors }: { sensors: Sensor[] }) {
  const { href } = useScope();
  const active = sensors.filter((s) => s.status === "active");
  const urgent = [
    ...active.filter((s) => s.drifting),
    ...active.filter((s) => !s.online && !s.drifting),
    ...active.filter((s) => s.online && !s.is_reference && !s.calibration_id),
  ];
  if (!urgent.length)
    return (
      <div className="px-4">
        <Empty title="Nothing needs you right now" />
      </div>
    );
  return (
    <ul className="divide-y">
      {urgent.slice(0, 7).map((s) => (
        <li key={s.id}>
          <Link
            href={href(s.drifting ? `/drift?sensor=${s.id}` : `/sensors/${s.id}`)}
            className="hover:bg-surface-2 flex items-center justify-between gap-3 px-4 py-2.5"
          >
            <span className="min-w-0">
              <span className="block truncate">{s.name}</span>
              <span className="text-muted block truncate text-xs">
                {s.drifting
                  ? "Check it or recalibrate"
                  : s.online
                    ? "No error range until it's calibrated"
                    : s.latest
                      ? `Last heard ${ago(s.latest.ts)}`
                      : "Never reported"}
              </span>
            </span>
            <SensorState sensor={s} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Sites({ sensors }: { sensors: Sensor[] }) {
  const sites = useSites(sensors);
  const trends = useQuery(q.trends());
  const client = useQueryClient();
  const { href, standard } = useScope();
  const values = new Map(trends.data?.map((t) => [t.sensor_id, t.values]));
  return (
    <Panel title="Sites" flush>
      <ul className="divide-y">
        {sites.map(({ site, worst, sensors: here }) => (
          <li key={site.id}>
            <Link
              href={worst ? href(`/sensors/${worst.id}`) : href("/network")}
              onMouseEnter={() => worst && void client.prefetchQuery(q.sensor(worst.id, standard))}
              className="hover:bg-surface-2 grid grid-cols-2 items-center gap-x-4 gap-y-1 px-4 py-3 md:grid-cols-[1.4fr_1.4fr_1fr_1.2fr]"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">{site.name}</span>
                <span className="text-muted block text-xs">{plural(here.length, "sensor")}</span>
              </span>
              <span className="justify-self-end md:justify-self-start">
                <CategoryLabel code={worst?.category} />
              </span>
              <span className="min-w-0">
                {worst && (
                  <>
                    <span className="text-muted block text-xs">
                      {POLLUTANTS[worst.pollutant]}
                      {worst.category_value != null &&
                        `, ${averageName(worst.category_hours).toLowerCase()}`}
                    </span>
                    {worst.category_value != null ? (
                      <span className="whitespace-nowrap">
                        <span className="num">{number(worst.category_value)}</span>{" "}
                        <span className="text-muted text-xs">{unitLabel(worst.unit)}</span>
                      </span>
                    ) : (
                      <Reading sensor={worst} />
                    )}
                  </>
                )}
              </span>
              <span className="min-w-0">
                {worst && values.has(worst.id) ? (
                  <Sparkline
                    values={values.get(worst.id) ?? []}
                    label={`${POLLUTANTS[worst.pollutant]} over the last 7 days`}
                  />
                ) : (
                  trends.isPending && <Skeleton className="h-7" />
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
