"use client";

import { useMemo } from "react";
import { useDayLook } from "@/components/sensor/day-strip";
import type { Bars } from "@/components/three/bars";
import type { Anchor } from "@/components/three/display";
import { View3D } from "@/components/three/view";
import { dateFormat, number, POLLUTANTS, unitLabel } from "@/lib/format";
import type { Compliance } from "@/lib/queries";

const load = () => import("@/components/three/bars").then((m) => m.createBars);
const DAY = 86_400_000;
const LONG = 30; // the length of the slab
const DEEP = 1.9; // from one site to the next
const MOST = 1400; // bars, also when a year is chosen
const shortDay = dateFormat({ day: "numeric", month: "short" });

const pad = (width: number) =>
  width < 700
    ? { left: 14, right: 14, top: 26, bottom: 40 }
    : { left: 192, right: 26, top: 30, bottom: 46 };

/** Every day of every site as a bar. The limit is a sheet of glass, and bad days break through it. */
export function Skyline({ data, className }: { data: Compliance; className: string }) {
  const look = useDayLook();
  const { view, days, rows, dates } = useMemo(() => {
    const keyOf = (r: { site_id: string; pollutant: string }) => `${r.site_id}${r.pollutant}`;
    const limits = new Map(data.rows.map((r) => [keyOf(r), r]));
    const shares = new Map<string, number[]>();
    for (const d of data.days) {
      const share = d.mean / (limits.get(keyOf(d))?.limit ?? Infinity);
      shares.set(keyOf(d), [...(shares.get(keyOf(d)) ?? []), share]);
    }
    const mean = (all: number[] = []) => all.reduce((a, b) => a + b, 0) / Math.max(all.length, 1);
    // The highest stand at the back, so that they hide nobody.
    const rows = [...data.rows].sort(
      (a, b) => mean(shares.get(keyOf(b))) - mean(shares.get(keyOf(a))),
    );
    const place = new Map(rows.map((r, i) => [keyOf(r), i]));
    const times = data.days.map((d) => Date.parse(d.day));
    const [first, last] = [Math.min(...times), Math.max(...times)];
    const span = Math.round((last - first) / DAY) + 1;
    // Over a long time each bar is a few days, and shows the worst of them.
    const step = Math.ceil((span * rows.length) / MOST);
    const columns = Math.ceil(span / step);
    const worst = new Map<string, Compliance["days"][number]>();
    for (const d of data.days) {
      const column = Math.floor((Date.parse(d.day) - first) / DAY / step);
      const cell = `${place.get(keyOf(d))}:${column}`;
      const known = worst.get(cell);
      if (!known || d.mean > known.mean) worst.set(cell, d);
    }
    const gap = LONG / columns;
    const half: [number, number] = [LONG / 2 + 0.7, (rows.length * DEEP) / 2 + 0.35];
    const at = (column: number) => (column - (columns - 1) / 2) * gap;
    const deep = (row: number) => (row - (rows.length - 1) / 2) * DEEP;
    const days = [...worst].map(([cell, d]) => {
      const [row = 0, column = 0] = cell.split(":").map(Number);
      return { d, row, column };
    });
    const every = Math.max(Math.round(columns / 5), 1);
    const dates = Array.from({ length: columns }, (_, i) => i)
      .filter((i) => i % every === 0 && i <= columns - every * 0.6)
      .map((column) => ({
        column,
        label: shortDay(new Date(first + column * step * DAY).toISOString().slice(0, 10)),
      }));
    const view: Bars = {
      bars: days.map(({ d, row, column }) => ({
        x: at(column),
        z: deep(row),
        tall: d.mean / (rows[row]?.limit ?? Infinity),
        color: look(d).color,
      })),
      wide: [Math.min(gap * 0.68, 0.9), 0.8],
      limit: true,
      labels: [
        ...rows.map((_, i): Anchor => ({ id: `row${i}`, at: [-half[0] - 0.5, 0, deep(i)] })),
        ...dates.map(({ column }): Anchor => ({
          id: `day${column}`,
          at: [at(column), 0, half[1] + 0.3],
        })),
        { id: "limit", at: [half[0], 1, half[1]] },
      ],
      frame: { half, turn: -0.2, pad, horizon: -0.55, far: 1.15 },
    };
    return { view, days, rows, dates };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the look changes with the data
  }, [data]);

  return (
    <View3D
      load={load}
      data={view}
      className={className}
      hint={(index) => {
        const { d, row } = days[index]!;
        const { site_name, pollutant, limit, unit } = rows[row]!;
        return (
          <>
            <span className="text-sm font-medium">{site_name}</span>
            <span className="text-muted ml-1.5">{POLLUTANTS[pollutant]}</span>
            <span className="mt-0.5 block">
              {look(d).label} {unitLabel(unit)}
            </span>
            <span className="text-muted block">{number(d.mean / limit)} times the limit</span>
          </>
        );
      }}
    >
      {rows.map((r, i) => (
        <span key={i} data-tip={`row${i}`}>
          <span className="halo absolute right-4 hidden w-40 -translate-y-1/2 truncate text-right text-xs min-[900px]:block">
            {r.site_name} <span className="text-muted">{POLLUTANTS[r.pollutant]}</span>
          </span>
        </span>
      ))}
      {dates.map(({ column, label }) => (
        <span key={column} data-tip={`day${column}`}>
          <span className="halo absolute -translate-x-1/2 pt-2 text-xs whitespace-nowrap">
            {label}
          </span>
        </span>
      ))}
      <span data-tip="limit">
        <span className="halo absolute top-1.5 right-0 text-xs font-medium whitespace-nowrap">
          Limit
        </span>
      </span>
    </View3D>
  );
}
