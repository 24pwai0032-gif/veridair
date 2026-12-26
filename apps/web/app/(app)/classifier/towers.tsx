"use client";

import { useMemo } from "react";
import { useTheme } from "@/components/shell/theme";
import type { Bars } from "@/components/three/bars";
import type { Anchor } from "@/components/three/display";
import { View3D } from "@/components/three/view";
import { percent, score } from "@/lib/format";
import type { ClassifierRun } from "@/lib/queries";

const load = () => import("@/components/three/bars").then((m) => m.createBars);
const [CELL, GAP] = [2.1, 3.2];
/** Right answers have the colour of calibrated values, wrong ones that of embers. */
const COLORS = {
  dark: { right: "#7fdde2", wrong: "#ff8a4c" },
  light: { right: "#0c7580", wrong: "#c2551a" },
};

const pad = (width: number) =>
  width < 700
    ? { left: width < 480 ? 14 : 70, right: 14, top: 20, bottom: 90 }
    : { left: Math.min(width * 0.4, 350), right: 40, top: 56, bottom: 96 };

/** Both models' answers as bars: right ones on the diagonal, mistakes beside it. */
export function Towers({
  reports,
  className,
}: {
  reports: { name: string; report: ClassifierRun["result"]["reports"][string] }[];
  className: string;
}) {
  const theme = useTheme();
  const { view, cells, labels } = useMemo(() => {
    const labels = reports[0]!.report.labels;
    const side = labels.length * CELL;
    const wide = reports.length * side + (reports.length - 1) * GAP;
    const half: [number, number] = [wide / 2 + 0.5, side / 2 + 0.4];
    const cells = reports.flatMap(({ name, report }, model) =>
      report.confusion.flatMap((row, actual) => {
        const total = row.reduce((a, b) => a + b, 0) || 1;
        return row.map((hours, said) => ({
          name,
          hours,
          share: hours / total,
          actual,
          said,
          x: -wide / 2 + model * (side + GAP) + (said + 0.5) * CELL,
          z: (actual + 0.5) * CELL - side / 2,
        }));
      }),
    );
    const view: Bars = {
      bars: cells.map(({ x, z, share, actual, said }) => ({
        x,
        z,
        tall: share,
        color: COLORS[theme][actual === said ? "right" : "wrong"],
      })),
      wide: [1.5, 1.5],
      limit: false,
      labels: [
        ...labels.map((_, i): Anchor => ({
          id: `actual${i}`,
          at: [-half[0] - 0.2, 0, (i + 0.5) * CELL - side / 2],
        })),
        ...reports.flatMap((_, model): Anchor[] => [
          {
            id: `model${model}`,
            at: [-wide / 2 + model * (side + GAP) + side / 2, 0, half[1]],
          },
          ...labels.map((_, i): Anchor => ({
            id: `said${model}${i}`,
            at: [-wide / 2 + model * (side + GAP) + (i + 0.5) * CELL, 0, half[1]],
          })),
        ]),
      ],
      frame: { half, turn: -0.3, pad, horizon: -0.5, far: 1.35 },
    };
    return { view, cells, labels };
  }, [reports, theme]);
  return (
    <View3D
      load={load}
      data={view}
      className={className}
      hint={(index) => {
        const { name, hours, share, actual, said } = cells[index]!;
        return (
          <>
            <span className="block text-sm font-medium">
              {name}: {actual === said ? "right" : "wrong"} in {hours.toLocaleString("en")} hours
            </span>
            The air was {labels[actual]}, the model said {labels[said]}.
            <span className="text-muted block">
              {percent(share)} of all hours with {labels[actual]} pollution
            </span>
          </>
        );
      }}
    >
      {labels.map((label, i) => (
        <span key={label} data-tip={`actual${i}`}>
          <span className="halo absolute right-0 hidden -translate-y-1/2 text-xs whitespace-nowrap @min-[480px]:block">
            {i === 0 && <span className="text-muted">Really </span>}
            {label}
          </span>
        </span>
      ))}
      {reports.map(({ name, report }, model) => (
        <span key={name}>
          {labels.map((label, i) => (
            <span key={label} data-tip={`said${model}${i}`}>
              <span className="halo absolute -translate-x-1/2 pt-2.5 text-xs whitespace-nowrap">
                {label}
              </span>
            </span>
          ))}
          <span data-tip={`model${model}`}>
            <span className="halo absolute -translate-x-1/2 pt-12 text-center whitespace-nowrap">
              <span className="num text-xl leading-none font-light sm:text-2xl">
                {score(report.macro_f1)}
              </span>
              <span className="ml-2 text-sm">{name}</span>
            </span>
          </span>
        </span>
      ))}
    </View3D>
  );
}
