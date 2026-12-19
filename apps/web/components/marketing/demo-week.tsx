"use client";

import { useState, type PointerEvent } from "react";
import { Segmented } from "@/components/ui/primitives";
import { number, percent } from "@/lib/format";
import week from "@/lib/demo-week.json";
import { linePath } from "@/lib/svg";

const [W, H] = [1000, 320];
const points = week.points as (number | null)[][];
const [RAW, REFERENCE, VALUE, LOW, HIGH] = [0, 1, 2, 3, 4] as const;
const TOP = Math.ceil((Math.max(...points.flat().map((v) => v ?? 0)) * 1.05) / 10) * 10;
const GRID = [0.25, 0.5, 0.75];
const x = (i: number) => (i / (points.length - 1)) * W;
const y = (v: number) => H - (v / TOP) * H;

const path = (column: number) =>
  linePath(
    points.map((row) => row[column]),
    x,
    y,
  );

/** The interval, as one closed shape for each unbroken run of hours. */
const band = (() => {
  const shapes: string[] = [];
  let run: number[] = [];
  const close = () => {
    if (run.length > 1) {
      const edge = (column: number, ids: number[]) =>
        ids.map((i) => `${x(i).toFixed(1)} ${y(points[i]![column]!).toFixed(1)}`).join("L");
      shapes.push(`M${edge(HIGH, run)}L${edge(LOW, [...run].reverse())}Z`);
    }
    run = [];
  };
  points.forEach((row, i) => (row[LOW] == null || row[HIGH] == null ? close() : run.push(i)));
  close();
  return shapes.join("");
})();

export function DemoWeek() {
  const [view, setView] = useState<"before" | "after">("after");
  const [at, setAt] = useState<number | null>(null);
  const after = view === "after";
  const row = at == null ? null : points[at];
  const track = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const share = (event.clientX - box.left) / box.width;
    setAt(Math.min(Math.max(Math.round(share * (points.length - 1)), 0), points.length - 1));
  };

  return (
    <figure className="bg-surface rounded-md border">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <Segmented
          label="Show the week"
          value={view}
          onChange={setView}
          options={[
            { value: "before", label: "As the sensor reports it" },
            { value: "after", label: "After calibration" },
          ]}
        />
        <p className="num min-h-5 text-xs" aria-live="off">
          {row ? (
            <>
              Day {Math.floor(at! / 24) + 1}, {String(at! % 24).padStart(2, "0")}:00 · reference{" "}
              {number(row[REFERENCE])} · sensor {number(row[after ? VALUE : RAW])}
              {after && row[LOW] != null && ` (${number(row[LOW])}–${number(row[HIGH])})`}
            </>
          ) : (
            <span className="text-muted">PM2.5, µg/m³, hourly</span>
          )}
        </p>
      </div>
      <div className="relative px-4 pt-4">
        {GRID.map((share) => (
          <span
            key={share}
            aria-hidden
            style={{ top: `calc(1rem + (100% - 1rem) * ${share})` }}
            className="num text-muted absolute right-4 z-1 mt-0.5 text-[11px]"
          >
            {TOP * (1 - share)}
          </span>
        ))}
        <svg
          role="img"
          aria-label={`One week of PM2.5. Typical error ${number(week.rmse.raw)} before calibration and ${number(week.rmse.value)} after.`}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="h-56 w-full touch-pan-y md:h-80"
          onPointerMove={track}
          onPointerLeave={() => setAt(null)}
        >
          {[...GRID, 1].map((g) => (
            <line
              key={g}
              x1="0"
              x2={W}
              y1={H * g}
              y2={H * g}
              stroke="var(--border)"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path
            d={band}
            fill="var(--chart-calibrated)"
            className="transition-opacity duration-200"
            opacity={after ? 0.18 : 0}
          />
          <path
            d={path(RAW)}
            fill="none"
            stroke="var(--chart-raw)"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
            className="transition-opacity duration-200"
            opacity={after ? 0.4 : 1}
          />
          <path
            d={path(REFERENCE)}
            fill="none"
            stroke="var(--chart-reference)"
            strokeWidth="2"
            strokeDasharray="5 3"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={path(VALUE)}
            fill="none"
            stroke="var(--chart-calibrated)"
            strokeWidth="2.5"
            vectorEffect="non-scaling-stroke"
            className="transition-opacity duration-200"
            opacity={after ? 1 : 0}
          />
          {at != null && (
            <line
              x1={x(at)}
              x2={x(at)}
              y1="0"
              y2={H}
              stroke="var(--muted)"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
      </div>
      <figcaption className="text-muted flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 text-xs">
        <span className="flex flex-wrap gap-x-4 gap-y-1">
          <Key color="var(--chart-reference)" dashed label="Reference instrument" />
          {after && <Key color="var(--chart-calibrated)" label="Calibrated, with its range" />}
          <Key color="var(--chart-raw)" label="Raw sensor" faint={after} />
        </span>
        <span>
          Typical error{" "}
          <b className="num text-text">{number(week.rmse[after ? "value" : "raw"])} µg/m³</b>
          {after && `. The range held the true value ${percent(week.inside)} of the time`}.
          Simulated data, real calibration.
        </span>
      </figcaption>
    </figure>
  );
}

type KeyProps = { color: string; label: string; dashed?: boolean; faint?: boolean };

function Key({ color, label, dashed, faint }: KeyProps) {
  return (
    <span className="flex items-center gap-1.5">
      <svg aria-hidden width="18" height="6" opacity={faint ? 0.4 : 1}>
        <line
          x1="0"
          x2="18"
          y1="3"
          y2="3"
          stroke={color}
          strokeWidth="2.5"
          strokeDasharray={dashed ? "4 3" : undefined}
        />
      </svg>
      {label}
    </span>
  );
}
