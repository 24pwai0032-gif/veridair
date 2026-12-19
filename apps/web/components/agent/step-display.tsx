"use client";

import { useMemo } from "react";
import { axis, Chart, tooltip, type Palette } from "@/components/charts/chart";
import { dateTime, number, plural, unitLabel } from "@/lib/format";
import type { Schemas } from "@/lib/api/client";

type Line = Schemas["LineChart"];
type Rows = Schemas["Table"];

/** What a tool found, as a small chart or table. */
export function StepDisplay({ display }: { display: Line | Rows }) {
  return display.kind === "line_chart" ? <Trend chart={display} /> : <Found table={display} />;
}

function Trend({ chart }: { chart: Line }) {
  const option = useMemo(
    () => (c: Palette) => {
      const times = chart.points.map(([t, ...rest]) => [Date.parse(t), ...rest] as const);
      const plain = { type: "line", symbol: "none", connectNulls: false };
      const band = { ...plain, stack: "band", silent: true, lineStyle: { width: 0 } };
      const ranged = times.some(([, , lo]) => lo != null);
      return {
        grid: { left: 8, right: 12, top: 28, bottom: 4, containLabel: true },
        tooltip: {
          trigger: "axis",
          ...tooltip(c),
          formatter: (hits: { dataIndex: number }[]) => {
            const point = chart.points[hits[0]?.dataIndex ?? -1];
            if (!point) return "";
            const [at, value, lo, hi] = point;
            const range = lo != null && hi != null ? ` (${number(lo)}–${number(hi)})` : "";
            return `${dateTime(at)}<br/><b>${number(value)}</b>${range}`;
          },
        },
        xAxis: { type: "time", ...axis(c), splitLine: { show: false } },
        yAxis: { type: "value", scale: true, name: unitLabel(chart.unit), ...axis(c) },
        series: [
          ...(ranged
            ? [
                { ...band, data: times.map(([t, , lo]) => [t, lo]) },
                {
                  ...band,
                  areaStyle: { color: c.calibrated, opacity: 0.2 },
                  data: times.map(([t, , lo, hi]) => [
                    t,
                    lo != null && hi != null ? hi - lo : null,
                  ]),
                },
              ]
            : []),
          {
            ...plain,
            lineStyle: { width: 1.6, color: c.calibrated },
            data: times.map(([t, value]) => [t, value]),
          },
        ],
      };
    },
    [chart],
  );
  return (
    <Chart
      option={option}
      className="h-52"
      label={`${chart.title}, ${unitLabel(chart.unit)}`}
      legend={<span className="text-xs font-medium">{chart.title}</span>}
      table={() => ({
        head: ["Time", `Value, ${unitLabel(chart.unit)}`, "Low", "High"],
        rows: chart.points.map(([t, ...values]) => [dateTime(t), ...values.map(number)]),
      })}
    />
  );
}

function Found({ table }: { table: Rows }) {
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="What was found">
      <table className="w-full text-left text-xs">
        <thead className="text-muted">
          <tr>
            {table.head.map((h) => (
              <th key={h} scope="col" className="py-1.5 pr-5 font-medium whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, i) => (
            <tr key={i} className="border-t">
              {row.map((cell, j) => (
                <td key={j} className={`py-1.5 pr-5 ${typeof cell === "number" ? "num" : ""}`}>
                  {cell == null || cell === "" ? "–" : String(cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {table.more > 0 && (
        <p className="text-muted border-t pt-1.5 text-xs">and {plural(table.more, "more row")}</p>
      )}
    </div>
  );
}
