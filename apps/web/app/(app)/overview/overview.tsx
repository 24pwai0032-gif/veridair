"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { air, hazeOf } from "@/components/sky/air";
import { Valley } from "@/components/three/valley";
import {
  averageName,
  calibratable,
  CategoryLabel,
  CategoryMark,
  Reading,
  SensorState,
  Sparkline,
  useStandard,
  useSites,
} from "@/components/ui/air";
import { Age } from "@/components/ui/age";
import { ButtonLink, Empty, Loaded, Panel, Skeleton, cx } from "@/components/ui/primitives";
import type { Schemas } from "@/lib/api/client";
import { number, plural, POLLUTANTS, unitLabel } from "@/lib/format";
import { q, type Sensor } from "@/lib/queries";
import { useRange, useScope } from "@/lib/scope";
import { WeekCurve } from "./week-curve";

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
  // Showing everything at once holds up a slow computer, so the lists follow in small steps.
  const lists = useDeferredValue(network.data);

  return (
    <div className="grid gap-5">
      <Loaded query={network} skeleton={<HeroSkeleton />}>
        {(list) =>
          list.length === 0 ? (
            <Panel>
              <h1 className="text-2xl font-light">Your air, once it arrives</h1>
              <Empty
                title="No sensors yet"
                action={
                  <ButtonLink href={href("/network")} variant="primary" icon="plus">
                    Add sensors
                  </ButtonLink>
                }
              >
                Follow live public sensors in any city, or upload a CSV of your own readings, and
                your network appears here.
              </Empty>
            </Panel>
          ) : (
            <Hero sensors={list} />
          )
        }
      </Loaded>
      <Loaded query={overview} skeleton={<Figures />}>
        {(data) => <Figures data={data} calibrated={sensors.data?.some((s) => s.calibration_id)} />}
      </Loaded>
      {lists && lists.length > 0 && (
        <div className="grid items-start gap-5 lg:grid-cols-12">
          <Panel title="Sites" flush className="lg:col-span-8">
            <Sites sensors={lists} />
          </Panel>
          <Panel title="Needs attention" flush className="lg:col-span-4">
            <Attention sensors={lists} />
          </Panel>
        </div>
      )}
    </div>
  );
}

// Tall enough for the longest category name and note, so picking another site moves nothing below.
const HERO =
  "relative grid min-h-[928px] content-between gap-6 md:min-h-[1020px] lg:min-h-[690px] xl:min-h-[754px]";
const WEEK = "min-h-34 md:min-h-45";

function HeroSkeleton() {
  return (
    <div className={HERO}>
      <div className="grid content-start gap-4 pt-6">
        <Skeleton className="h-24 w-full max-w-md" />
        <Skeleton className="h-20 w-44" />
      </div>
      <Skeleton className={WEEK} />
    </div>
  );
}

/** The air now, at the worst site or the one you pick, over the whole network in 3D. */
function Hero({ sensors }: { sensors: Sensor[] }) {
  const sites = useSites(sensors);
  const { categories, indexCode } = useStandard();
  const { href } = useScope();
  const [chosen, setChosen] = useState<string | null>(null);
  const rank = (code?: string | null) => (code ? (categories.get(code)?.rank ?? -1) : -1);
  const worst = [...sites].sort(
    (a, b) =>
      rank(b.worst?.category) - rank(a.worst?.category) ||
      (b.worst?.category_value ?? 0) - (a.worst?.category_value ?? 0),
  )[0];
  const shown = sites.find((s) => s.site.id === chosen) ?? worst;
  const sensor = shown?.worst;
  const category = sensor?.category ? categories.get(sensor.category) : undefined;
  const dust = sensor?.pollutant === "pm25" ? sensor.category_value : null;
  useEffect(() => air.set(hazeOf(dust)), [dust]);
  const week = useRange("range=7d");
  const days = useQuery({ ...q.days(sensor?.id ?? "", week, indexCode), enabled: Boolean(sensor) });

  const places = useMemo(
    () =>
      sites.map(({ site, worst: s, drifting }) => {
        const look = s?.category ? categories.get(s.category) : undefined;
        const value = s?.pollutant === "pm25" ? (s.category_value ?? null) : null;
        return {
          id: site.id,
          name: site.name,
          lat: site.lat,
          lon: site.lon,
          value: value == null ? null : Number(value.toFixed(1)),
          color: look?.color ?? null,
          alert: drifting,
          label: `${look?.label ?? "no current category"}${drifting ? ", a sensor is drifting" : ""}`,
        };
      }),
    [sites, categories],
  );
  if (!shown) return <h1 className="py-6 text-3xl font-light">No sites yet</h1>;
  return (
    <section className={HERO}>
      <div className="pointer-events-none relative z-1 min-h-[23rem] max-w-[26rem] pt-4 lg:min-h-0 lg:max-w-[15rem] lg:pt-8 xl:max-w-[26rem] [&_a]:pointer-events-auto">
        <h1 className="text-3xl leading-[1.05] font-light xl:text-4xl">
          {category?.label ?? "No current reading"}
          <span className="text-muted mt-2 block text-lg xl:text-xl">at {shown.site.name}</span>
        </h1>
        {sensor?.category_value != null && (
          <p className="mt-5">
            <span className="num text-4xl leading-none font-extralight tracking-tight xl:text-5xl">
              {number(sensor.category_value)}
            </span>
            <span className="text-muted ml-2 text-base">{unitLabel(sensor.unit)}</span>
            <span className="mt-2 flex items-center gap-2">
              <CategoryMark category={category} size={12} />
              {POLLUTANTS[sensor.pollutant]}, {averageName(sensor.category_hours).toLowerCase()}
            </span>
            {sensor.latest && (
              <span className="text-muted mt-1 block">
                Latest reading <span className="num text-text">{number(sensor.latest.value)}</span>,{" "}
                <Age at={sensor.latest.ts} />
              </span>
            )}
          </p>
        )}
        {sensor && (
          <p className="text-muted mt-4 max-w-[34ch]">
            {sensor.is_reference
              ? "Measured by a reference instrument."
              : sensor.calibration_id
                ? "Measured by a calibrated sensor."
                : "This sensor isn’t calibrated, so the true value could be quite different."}{" "}
            <Link
              href={href(`/sensors/${sensor.id}`)}
              className="text-text underline underline-offset-4"
            >
              Open {sensor.name}
            </Link>
          </p>
        )}
      </div>
      <div className="relative h-80 md:h-96 lg:absolute lg:inset-y-0 lg:right-0 lg:left-[15rem] lg:h-[510px] xl:left-[340px]">
        <Valley places={places} picked={shown.site.id} onPick={setChosen} />
      </div>
      <div className="relative">
        <div className={`grid ${WEEK}`}>
          <Loaded query={days} skeleton={<Skeleton />}>
            {(list) => <WeekCurve days={list.slice(-7)} name={shown.site.name} />}
          </Loaded>
        </div>
        <p className="text-muted mt-2 text-xs">
          Column height is the 24-hour PM2.5 average. Drag to turn the view. The dust in the sky
          follows the site shown. Hills are decorative.
        </p>
      </div>
    </section>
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

const TICKS = 25;
/** A dial of ticks, lit up to the share. It repeats the number beside it, so it stays silent. */
function Dial({ share, tone = "text-text" }: { share: number; tone?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 84 52" className={cx("hidden h-13 w-21 shrink-0 sm:block", tone)}>
      {Array.from({ length: TICKS }, (_, i) => (
        <line
          key={i}
          x1="42"
          x2="42"
          y1="4"
          y2="13"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          opacity={i / (TICKS - 1) <= share && share > 0 ? 1 : 0.22}
          transform={`rotate(${-90 + (180 * i) / (TICKS - 1)} 42 46)`}
        />
      ))}
    </svg>
  );
}

function Figure({
  label,
  value,
  note,
  tone,
  share,
}: {
  label: string;
  value: ReactNode;
  note: ReactNode;
  tone?: string;
  /** How far round the dial, from 0 to 1. */
  share: number;
}) {
  return (
    <div className="glass min-w-0 rounded-md p-4 md:p-5">
      <dt className="text-sm">{label}</dt>
      <dd className="mt-3 flex items-end justify-between gap-2">
        <span className={cx("num text-3xl leading-none font-light whitespace-nowrap", tone)}>
          {value}
        </span>
        <Dial share={share} tone={tone} />
      </dd>
      <dd className="text-muted mt-3 line-clamp-3 text-xs">{note}</dd>
    </div>
  );
}

/** How sure the number of days over the limit is. */
function doubt(data: Schemas["OverviewOut"]): string {
  const { exceedance_days: days, exceedance_days_low: low, exceedance_days_high: high } = data;
  const guessed = data.exceedance_days_uncalibrated;
  if (guessed) return `${guessed === days ? "All" : guessed} from uncalibrated sensors`;
  return low === high ? "" : `Could be ${low} to ${high}`;
}

function Figures({ data, calibrated }: { data?: Schemas["OverviewOut"]; calibrated?: boolean }) {
  const wait = <span className="skeleton inline-block h-8 w-16 align-middle" aria-hidden />;
  const of = (part = 0, whole = 0) => (whole ? part / whole : 0);
  const offline = data ? data.sensors_total - data.sensors_online : 0;
  return (
    <dl className="grid grid-cols-2 gap-3 md:gap-5 xl:grid-cols-4">
      <Figure
        label="Sensors online"
        share={of(data?.sensors_online, data?.sensors_total)}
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
        share={of(data?.sensors_drifting, data?.sensors_total)}
        value={data ? <Count value={data.sensors_drifting} /> : wait}
        tone={data?.sensors_drifting ? "text-danger" : undefined}
        note={
          data
            ? data.sensors_drifting
              ? "Error well above its calibration"
              : calibrated === false
                ? "Only calibrated sensors are checked"
                : "No open alerts"
            : "Checking"
        }
      />
      <Figure
        label="Data completeness"
        share={of(data?.completeness_pct ?? 0, 100)}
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
        share={of(data?.exceedance_days, data?.days_measured)}
        value={
          data ? (
            <>
              <Count value={data.exceedance_days} />
              <span className="text-muted text-lg">/{data.days_measured}</span>
            </>
          ) : (
            wait
          )
        }
        note={["All sites, last 30 days", data && doubt(data)].filter(Boolean).join(". ")}
      />
    </dl>
  );
}

function Attention({ sensors }: { sensors: Sensor[] }) {
  const { href } = useScope();
  const active = sensors.filter((s) => s.status === "active");
  const canCalibrate = calibratable(active);
  const urgent = [
    ...active.filter((s) => s.drifting),
    ...active.filter((s) => !s.online && !s.drifting),
    ...active.filter((s) => s.online && !s.calibration_id && canCalibrate(s)),
  ];
  if (!urgent.length)
    return (
      <div className="px-5">
        <Empty title="Nothing needs you right now" />
      </div>
    );
  return (
    <ul className="divide-y">
      {urgent.slice(0, 7).map((s) => (
        <li key={s.id}>
          <Link
            href={href(s.drifting ? `/drift?sensor=${s.id}` : `/sensors/${s.id}`)}
            className="hover:bg-surface-2 flex items-center justify-between gap-3 px-5 py-2.5"
          >
            <span className="min-w-0">
              <span className="line-clamp-2">{s.name}</span>
              <span className="text-muted block truncate text-xs">
                {s.drifting
                  ? "Check it or recalibrate"
                  : s.online
                    ? "No error range until it's calibrated"
                    : s.latest
                      ? ["Last heard ", <Age key="age" at={s.latest.ts} />]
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
    <ul className="divide-y">
      {sites.map(({ site, worst, sensors: here }) => (
        <li key={site.id}>
          <Link
            href={worst ? href(`/sensors/${worst.id}`) : href("/network")}
            onMouseEnter={() => worst && void client.prefetchQuery(q.sensor(worst.id, standard))}
            className="hover:bg-surface-2 grid grid-cols-2 items-center gap-x-4 gap-y-1 px-5 py-3 md:grid-cols-[1.4fr_1.4fr_1fr_1.2fr]"
          >
            <span className="min-w-0">
              <span className="line-clamp-2 font-medium">{site.name}</span>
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
  );
}
