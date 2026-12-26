"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { number, unitLabel } from "@/lib/format";
import { linePath } from "@/lib/svg";
import { q, type Sensor, type Standard } from "@/lib/queries";
import { useScope } from "@/lib/scope";
import { Badge, cx } from "./primitives";

export type Category = Standard["categories"][number];

/** The chosen standard, or EPA when the choice (a guideline) has no categories to show. */
export function useStandard() {
  const { standard } = useScope();
  const all = useQuery(q.standards());
  return useMemo(() => {
    const chosen = all.data?.find((s) => s.code === standard);
    const index =
      chosen?.kind === "index" ? chosen : all.data?.find((s) => s.code === "us_epa_2024");
    const categories = new Map(index?.categories.map((c, i) => [c.code, { ...c, rank: i }]));
    const indexCode = index?.code ?? "us_epa_2024";
    return { chosen, index, categories, indexCode, pending: all.isPending };
  }, [all.data, all.isPending, standard]);
}

/** Tells which sensors could be calibrated: a reference has to measure the same pollutant. */
export function calibratable(network: Sensor[] = []) {
  const measured = new Set(network.filter((s) => s.is_reference).map((s) => s.pollutant));
  return (s: Sensor) => !s.is_reference && measured.has(s.pollutant);
}

/** One entry per site: its worst current category, as official indexes report it. */
export function useSites(sensors: Sensor[]) {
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

/** Category shapes, so the meaning survives without colour: more sides filled means worse air. */
export function CategoryMark({
  category,
  size = 12,
}: {
  category?: Pick<Category, "color"> & { rank: number };
  size?: number;
}) {
  if (!category)
    return (
      <span
        aria-hidden
        className="border-muted inline-block shrink-0 rounded-full border border-dashed"
        style={{ width: size, height: size }}
      />
    );
  const shape = ["50%", "30%", "0", "0", "0", "0"][category.rank] ?? "0";
  return (
    <span
      aria-hidden
      className="inline-block shrink-0 shadow-[0_0_0_1px_rgb(0_0_0/0.35)]"
      style={{
        width: size,
        height: size,
        background: category.color,
        borderRadius: shape,
        transform: category.rank >= 3 ? "rotate(45deg) scale(0.85)" : undefined,
      }}
    />
  );
}

export function CategoryLabel({ code }: { code: string | null | undefined }) {
  const { categories } = useStandard();
  const category = code ? categories.get(code) : undefined;
  return (
    <span className="inline-flex items-center gap-2">
      <CategoryMark category={category} />
      <span className={category ? "" : "text-muted"}>
        {category?.label ?? "No current category"}
      </span>
    </span>
  );
}

/** A value with the range it could really be. */
export function Reading({ sensor }: { sensor: Pick<Sensor, "latest" | "unit"> }) {
  const { latest, unit } = sensor;
  if (!latest) return <span className="text-muted">No readings</span>;
  return (
    <span className="whitespace-nowrap">
      <span className="num">{number(latest.value)}</span>{" "}
      <span className="text-muted text-xs">{unitLabel(unit)}</span>
      {latest.lo != null && latest.hi != null && (
        <span className="num text-muted ml-2 text-xs">
          {number(latest.lo)}–{number(latest.hi)}
        </span>
      )}
    </span>
  );
}

/** The range a reading could really be in, as a line with the reading as a light on it. */
export function RangeLine({
  low,
  value,
  high,
  className,
}: {
  low: number;
  value: number;
  high: number;
  className?: string;
}) {
  const share = (value - low) / (high - low || 1);
  return (
    <span className={cx("block", className)}>
      <span aria-hidden className="relative my-2 block h-px bg-current/60">
        {[0, 100].map((at) => (
          <span
            key={at}
            className="absolute -top-1.5 h-3 w-0.5 -translate-x-1/2 bg-current"
            style={{ left: `${at}%` }}
          />
        ))}
        <span
          className="absolute top-0 size-3 -translate-1/2 rounded-full bg-current shadow-[0_0_0_5px_color-mix(in_srgb,currentColor_22%,transparent),0_0_24px_6px_color-mix(in_srgb,currentColor_40%,transparent)]"
          style={{ left: `${Math.min(Math.max(share, 0), 1) * 100}%` }}
        />
      </span>
      <span className="num flex justify-between text-sm">
        <span>
          <span className="sr-only">Likely between </span>
          {number(low)}
        </span>
        <span>
          <span className="sr-only">and </span>
          {number(high)}
        </span>
      </span>
    </span>
  );
}

/** The category now, with the average it is based on. That can be far from the latest reading. */
export function CategoryNow({ sensor }: { sensor: Sensor }) {
  return (
    <span className="inline-block">
      <CategoryLabel code={sensor.category} />
      {sensor.category_value != null && (
        <span className="text-muted block text-xs">
          {averageName(sensor.category_hours)}{" "}
          <span className="num">{number(sensor.category_value)}</span>
        </span>
      )}
    </span>
  );
}

export const averageName = (hours: number | null | undefined) =>
  !hours || hours === 1 ? "Latest hour" : `${hours}-hour average`;

export function SensorState({ sensor }: { sensor: Sensor }) {
  if (sensor.status === "paused") return <Badge icon="pause">Paused</Badge>;
  if (sensor.status === "retired") return <Badge>Retired</Badge>;
  if (!sensor.online)
    return (
      <Badge tone="warning" icon="alert">
        Offline
      </Badge>
    );
  if (sensor.drifting)
    return (
      <Badge tone="danger" icon="alert">
        Drifting
      </Badge>
    );
  if (sensor.is_reference) return <Badge icon="check">Reference</Badge>;
  if (!sensor.calibration_id) return <Badge icon="info">Not calibrated</Badge>;
  return (
    <Badge tone="success" icon="check">
      Calibrated
    </Badge>
  );
}

/** A count and the range it could be, drawn against the number of days watched. */
export function RangeBar({
  low,
  value,
  high,
  of,
}: {
  low: number;
  value: number;
  high: number;
  of: number;
}) {
  const at = (n: number) => `${(100 * n) / Math.max(of, 1)}%`;
  return (
    <span aria-hidden className="bg-surface-2 relative block h-2 w-full rounded-full">
      <span
        className="bg-reference absolute inset-y-0 rounded-full opacity-40"
        style={{ left: at(low), width: `max(2px, ${(100 * (high - low)) / Math.max(of, 1)}%)` }}
      />
      <span className="bg-text absolute -inset-y-0.5 w-0.5" style={{ left: at(value) }} />
    </span>
  );
}

export function Sparkline({ values, label }: { values: (number | null)[]; label: string }) {
  const known = values.filter((v): v is number => v != null);
  if (known.length < 2) return <span className="text-muted text-xs">Not enough data</span>;
  const low = Math.min(...known);
  const span = Math.max(...known) - low || 1;
  const path = linePath(
    values,
    (i) => (i / (values.length - 1)) * 100,
    (v) => 26 - ((v - low) / span) * 24,
  );
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox="0 0 100 28"
      preserveAspectRatio="none"
      className="h-7 w-full"
    >
      <path
        d={path}
        fill="none"
        stroke="var(--chart-calibrated)"
        strokeWidth="1.5"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
