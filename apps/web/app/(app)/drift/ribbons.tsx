"use client";

import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import type { Anchor } from "@/components/three/display";
import type { Ribbons } from "@/components/three/ribbons";
import { View3D } from "@/components/three/view";
import { cx } from "@/components/ui/primitives";
import { dateFormat, day, number, unitLabel } from "@/lib/format";
import { q, type Sensor } from "@/lib/queries";

const load = () => import("@/components/three/ribbons").then((m) => m.createRibbons);
const [LONG, DEEP, MOST] = [30, 2.5, 6];
const shortDay = dateFormat({ day: "numeric", month: "short" });

const pad = (width: number) =>
  width < 700
    ? { left: 14, right: 14, top: 40, bottom: 40 }
    : { left: 60, right: 190, top: 40, bottom: 46 };

/** The error of every calibrated sensor over time, each against its own limit. */
export function ErrorRibbons({
  sensors,
  onPick,
  className,
}: {
  sensors: Sensor[];
  onPick: (id: string) => void;
  className: string;
}) {
  const chosen = useMemo(
    () => [...sensors].sort((a, b) => Number(b.drifting) - Number(a.drifting)).slice(0, MOST),
    [sensors],
  );
  const all = useQueries({
    queries: chosen.map((s) => q.error(s.id)),
    combine: (results) => ({
      data: results.map((r) => r.data),
      ready: results.every((r) => r.data || r.error),
    }),
  });
  const shown = useMemo(() => {
    if (!all.ready) return null;
    const lines = chosen
      .flatMap((sensor, i) => {
        const data = all.data[i];
        if (!data || data.points.length < 2) return [];
        return [{ sensor, data, now: data.points.at(-1)!.rmse / data.points.at(-1)!.threshold }];
      })
      .sort((a, b) => b.now - a.now); // the highest at the back, where it hides nobody
    if (!lines.length) return null;
    const times = lines.flatMap(({ data }) => data.points.map((p) => Date.parse(p.day)));
    const [first, last] = [Math.min(...times), Math.max(...times)];
    const at = (when: number) => ((when - first) / (last - first || 1) - 0.5) * LONG;
    const deep = (row: number) => (row - (lines.length - 1) / 2) * DEEP;
    const half: [number, number] = [LONG / 2 + 0.6, (lines.length * DEEP) / 2 + 0.3];
    const dates = [0, 0.25, 0.5, 0.75, 1].map((share) => {
      const when = first + Math.round(((last - first) * share) / 86_400_000) * 86_400_000;
      return { x: at(when), label: shortDay(new Date(when).toISOString().slice(0, 10)) };
    });
    const view: Ribbons = {
      wide: 0.8,
      ribbons: lines.map(({ data }, row) => ({
        z: deep(row),
        points: data.points.map((p) => ({
          x: at(Date.parse(p.day)),
          value: p.rmse / p.threshold,
        })),
      })),
      labels: [
        ...lines.map(({ now }, i): Anchor => ({ id: `end${i}`, at: [LONG / 2, now, deep(i)] })),
        ...dates.map(({ x }, i): Anchor => ({ id: `day${i}`, at: [x, 0, half[1] + 0.3] })),
        { id: "limit", at: [-half[0], 1, half[1]] },
      ],
      frame: { half, turn: -0.24, pad, horizon: -0.45, far: 1.15 },
    };
    return { view, lines, dates };
  }, [chosen, all]);
  // Its room is kept from the start, before anybody knows which sensors there are.
  if (!sensors.length || !all.ready) return <div className={className} />;
  if (!shown) return null;
  const { view, lines, dates } = shown;
  return (
    <View3D
      load={load}
      data={view}
      className={className}
      onPick={(index) => onPick(lines[Math.floor(index / 10_000)]!.sensor.id)}
      hint={(index) => {
        const { sensor, data } = lines[Math.floor(index / 10_000)]!;
        const point = data.points[index % 10_000]!;
        return (
          <>
            <span className="block text-sm font-medium">{sensor.name}</span>
            {day(point.day)}: error {number(point.rmse)} {unitLabel(data.unit)}
            <span className="text-muted block">
              {number(point.rmse / point.threshold)} times its limit
            </span>
          </>
        );
      }}
    >
      {lines.map(({ sensor, now }, i) => (
        <span key={sensor.id} data-tip={`end${i}`}>
          <span className="halo absolute left-6 hidden w-44 -translate-y-1/2 text-xs leading-tight min-[900px]:block">
            <span className="block truncate font-medium">{sensor.name}</span>
            <span className={cx(now > 1 && "text-danger")}>{number(now)} × its limit</span>
          </span>
        </span>
      ))}
      {dates.map(({ label }, i) => (
        <span key={i} data-tip={`day${i}`}>
          <span className="halo absolute -translate-x-1/2 pt-2 text-xs whitespace-nowrap">
            {label}
          </span>
        </span>
      ))}
      <span data-tip="limit">
        <span className="halo absolute bottom-1 left-1 text-xs font-medium min-[900px]:right-2 min-[900px]:bottom-auto min-[900px]:left-auto min-[900px]:-translate-y-1/2">
          Limit
        </span>
      </span>
    </View3D>
  );
}
