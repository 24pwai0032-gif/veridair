"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Cloud } from "@/components/three/cloud";
import { View3D } from "@/components/three/view";
import { Segmented, Skeleton } from "@/components/ui/primitives";
import { prefersStill } from "@/lib/graphics";
import { number, unitLabel } from "@/lib/format";
import type { Calibration } from "@/lib/queries";

const load = () => import("@/components/three/cloud").then((m) => m.createCloud);
const [LONG, DEEP] = [24, 9];

const pad = (width: number) =>
  width < 480
    ? { left: 12, right: 12, top: 24, bottom: 36 }
    : { left: 24, right: 112, top: 24, bottom: 40 };

type Side = "before" | "after";

/** As tall as the cloud, which comes later than the panels below it. */
export const CloudSkeleton = () => (
  <div className="grid h-[476px] content-start gap-4 sm:h-[576px] lg:-mt-32 lg:h-[480px] lg:content-end lg:pb-12">
    <Skeleton className="h-31 w-44" />
    <Skeleton className="h-10 w-72 max-w-full rounded-full" />
  </div>
);

/** How far off each test hour was, and the space that holds 9 in 10 of them. */
export function ErrorCloud({ calibration }: { calibration: Calibration }) {
  const { scatter, algorithm, unit } = calibration.model_card;
  const [side, setSide] = useState<Side>(() => (prefersStill() ? "after" : "before"));
  // It starts out uncalibrated, and then calibrates itself once.
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  const { hours, within, most } = useMemo(() => {
    const off = (key: Side) => scatter.map((p) => p[key] - p.reference);
    const [before, after] = [off("before"), off("after")];
    const most = Math.max(...[...before, ...after].map(Math.abs), 0.1);
    const nine = (all: number[]) =>
      all.map(Math.abs).sort((a, b) => a - b)[Math.ceil(all.length * 0.9) - 1] ?? 0;
    const values = scatter.map((p) => p.reference);
    const [low, high] = [Math.min(...values), Math.max(...values)];
    const hours = scatter.map((p, i) => ({
      x: (i / Math.max(scatter.length - 1, 1) - 0.5) * LONG,
      z: (0.5 - (p.reference - low) / (high - low || 1)) * DEEP, // dirtier air further back
      before: before[i]! / most,
      after: after[i]! / most,
    }));
    return { hours, within: { before: nine(before), after: nine(after) }, most };
  }, [scatter]);
  const view = useMemo((): Cloud => {
    const half: [number, number] = [LONG / 2 + 0.7, DEEP / 2 + 0.7];
    return {
      hours,
      after: side === "after",
      within: [within.before / most, within.after / most],
      labels: [
        { id: "high", at: [half[0], 0, half[1]] },
        { id: "low", at: [half[0], 0, half[1]] },
        { id: "truth", at: [half[0], 0, half[1]] },
      ],
      frame: { half, turn: -0.3, pad, horizon: -0.4, far: 1.25 },
    };
  }, [hours, within, most, side]);
  const near = number(within[side]);

  return (
    <section
      aria-label="How far off it is"
      className="grid items-end gap-x-6 gap-y-4 lg:-mt-32 lg:grid-cols-[18rem_minmax(0,1fr)]"
    >
      <div className="relative z-1 grid justify-items-start gap-4 lg:pb-12">
        <p className="halo">
          9 of 10 test hours are within
          <span className="num mt-2 mb-3 block text-4xl leading-none font-extralight whitespace-nowrap">
            {near} <span className="text-lg font-normal">{unitLabel(unit)}</span>
          </span>
          of the reference
        </p>
        <div className="glass-blur rounded-full p-0.5">
          <Segmented
            label="Show the errors of"
            value={side}
            onChange={(chosen) => {
              clearTimeout(timer.current);
              setSide(chosen);
            }}
            options={[
              { value: "before", label: "Simple linear fit" },
              { value: "after", label: `Calibrated (${algorithm})` },
            ]}
          />
        </div>
      </div>
      <View3D
        load={load}
        data={view}
        className="h-[280px] sm:h-[380px] lg:h-[480px]"
        onDrawn={() => (timer.current = window.setTimeout(() => setSide("after"), 3200))}
        hint={(index) => {
          const { reference, ...values } = scatter[index]!;
          const error = values[side] - reference;
          return (
            <>
              <span className="block text-sm font-medium">
                {number(Math.abs(error))} {unitLabel(unit)} too {error < 0 ? "low" : "high"}
              </span>
              <span className="text-muted">
                Reference {number(reference)}, sensor {number(values[side])}
              </span>
            </>
          );
        }}
      >
        {[
          ["high", `+${near}`, "bg-calibrated"],
          ["truth", "Reference", "bg-reference"],
          ["low", `−${near}`, "bg-calibrated"],
        ].map(([id, text, tone]) => (
          <span key={id} data-tip={id}>
            <span className="halo num absolute left-2 hidden -translate-y-1/2 items-center gap-1.5 text-xs font-medium whitespace-nowrap @min-[480px]:flex">
              <span className={`h-0.5 w-2.5 rounded-full ${tone}`} /> {text}
            </span>
          </span>
        ))}
      </View3D>
    </section>
  );
}
