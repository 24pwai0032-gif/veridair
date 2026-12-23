"use client";

import { useMemo } from "react";
import { Change } from "@/components/sensor/calibration-card";
import { number, unitLabel } from "@/lib/format";
import type { Calibration } from "@/lib/queries";
import { axis, Chart, tooltip, type Palette } from "./chart";

/** Each test hour against the reference, before and after. Perfect readings sit on the diagonal. */
export function BeforeAfter({ calibration }: { calibration: Calibration }) {
  const card = calibration.model_card;
  const unit = unitLabel(card.unit);
  const top = useMemo(() => {
    const all = card.scatter.flatMap((p) => [p.reference, p.before, p.after]);
    return Math.ceil(Math.max(...all, 1) * 1.05);
  }, [card.scatter]);
  const sides = [
    { key: "before", title: "Simple linear fit", scores: card.baseline_metrics },
    { key: "after", title: `Calibrated (${card.algorithm})`, scores: card.metrics },
  ] as const;

  return (
    <div className="grid gap-6">
      <p>
        Over {card.hours.test?.toLocaleString("en")} later hours the model had never seen, the
        typical error is{" "}
        {card.sensor_metrics && (
          <>
            <Change before={card.sensor_metrics.rmse ?? 0} after={card.metrics.rmse ?? 0} /> than
            the sensor’s own values, and{" "}
          </>
        )}
        <Change before={card.baseline_metrics.rmse ?? 0} after={card.metrics.rmse ?? 0} /> than a
        simple linear fit of the same sensor.
      </p>
      <div className="grid gap-6 md:grid-cols-2">
        {sides.map(({ key, title, scores }) => (
          <div key={key} className="min-w-0">
            <h3 className="font-medium">{title}</h3>
            <p className="text-muted text-xs">
              RMSE <span className="num text-text">{number(scores.rmse)}</span> {unit}, R²{" "}
              <span className="num text-text">{number(scores.r2)}</span>
            </p>
            <Scatter points={card.scatter} side={key} top={top} unit={unit} title={title} />
          </div>
        ))}
      </div>
    </div>
  );
}

function Scatter({
  points,
  side,
  top,
  unit,
  title,
}: {
  points: Calibration["model_card"]["scatter"];
  side: "before" | "after";
  top: number;
  unit: string;
  title: string;
}) {
  const option = useMemo(
    () => (c: Palette) => {
      const scale = (name: string, gap: number) => ({
        type: "value",
        min: 0,
        max: top,
        name,
        nameLocation: "middle",
        nameGap: gap,
        ...axis(c),
      });
      return {
        grid: { left: 52, right: 12, top: 10, bottom: 44 },
        xAxis: scale(`Reference, ${unit}`, 26),
        yAxis: scale(`Sensor, ${unit}`, 34),
        tooltip: {
          ...tooltip(c),
          formatter: ({ value }: { value: [number, number] }) =>
            `Reference <b>${number(value[0])}</b><br/>Sensor <b>${number(value[1])}</b>`,
        },
        series: [
          {
            type: "scatter",
            symbolSize: 8,
            data: points.map((p) => [p.reference, p[side]]),
            itemStyle: { color: side === "after" ? c.calibrated : c.raw, opacity: 0.55 },
            markLine: {
              silent: true,
              symbol: "none",
              animation: false,
              label: { show: false },
              lineStyle: { color: c.text, type: "solid", width: 1, opacity: 0.6 },
              data: [[{ coord: [0, 0] }, { coord: [top, top] }]],
            },
          },
        ],
      };
    },
    [points, side, top, unit],
  );
  return (
    <Chart
      option={option}
      label={`${title} against the reference`}
      className="aspect-square max-h-[380px] w-full"
      exportName={`calibration-${side}`}
      table={() => ({
        head: [`Reference, ${unit}`, `Sensor, ${unit}`],
        rows: points.map((p) => [number(p.reference), number(p[side])]),
      })}
    />
  );
}
