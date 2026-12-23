"use client";

import { useMemo, useState } from "react";
import { cutOff } from "@/lib/cut-off";
import { dateFormat, number, unitLabel } from "@/lib/format";
import type { Series } from "@/lib/queries";
import type { Range } from "@/lib/scope";
import {
  axis,
  Chart,
  escapeHtml,
  Legend,
  timeAxis,
  tooltip,
  type LegendItem,
  type Palette,
} from "./chart";

type Key = "calibrated" | "reference" | "raw";
type Input = { calibrated?: Series; reference?: Series; raw?: Series };
const LABEL: Record<Key, string> = { calibrated: "Calibrated", reference: "Reference", raw: "Raw" };
const FLAG = ["", "Filled in", "Unusual for that week", "Missing"];

type Hit = { seriesName: string; value: [number, number | null, number?]; marker: string };

const stamp = dateFormat({
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const dayMonth = dateFormat({ day: "numeric", month: "short" });

function describe(hits: Hit[]): string {
  const first = hits[0];
  if (!first) return "";
  const of = (name: string) => hits.find((h) => h.seriesName === name)?.value[1];
  const [low, width] = [of("lo"), of("range")];
  const rows = hits
    .filter((h) => !["lo", "range"].includes(h.seriesName) && h.value[1] != null)
    .map((h) => {
      if (h.seriesName === "Flagged") return `${h.marker}${FLAG[h.value[2] ?? 0]}`;
      const range =
        h.seriesName === LABEL.calibrated && low != null && width != null
          ? ` (${number(low)}–${number(low + width)})`
          : "";
      return `${h.marker}${escapeHtml(h.seriesName)} <b>${number(h.value[1])}</b>${range}`;
    });
  return [`<span style="opacity:.7">${stamp(first.value[0])}</span>`, ...rows].join("<br/>");
}

/**
 * Raw, calibrated and reference on one axis when they share a unit. A raw signal in another unit
 * gets its own panel underneath, because two scales on one chart invite false comparisons. The
 * axis covers the whole range, so that missing days show.
 */
export function SeriesChart({ data, name, range }: { data: Input; name: string; range: Range }) {
  const [hidden, setHidden] = useState<Set<Key>>(new Set());
  const keys = (["calibrated", "reference", "raw"] as const).filter((k) => data[k]?.points.length);
  const shownKey = keys.filter((k) => !hidden.has(k)).join();
  const main = data.calibrated ?? data.reference ?? data.raw;
  const split = Boolean(
    data.raw && main && data.raw.unit !== main.unit && shownKey.includes("raw"),
  );

  const marked = data.raw?.points.some((p) => p.value != null && (p.flag === 1 || p.flag === 2));
  const lines: LegendItem[] = keys.map((key) => ({
    key,
    label: LABEL[key],
    color: `var(--chart-${key})`,
    dashed: key === "reference",
    on: !hidden.has(key),
    toggle: () =>
      setHidden((old) => {
        const next = new Set(old);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
  }));
  const dots: LegendItem = {
    key: "flagged",
    label: "Unusual or filled in",
    color: "var(--warning)",
    dot: true,
  };
  const items = marked && !hidden.has("raw") ? [...lines, dots] : lines;

  const option = useMemo(
    () => (c: Palette) => {
      const { calibrated, reference, raw } = data;
      const visible = new Set(shownKey.split(","));
      const [from, to] = [Date.parse(range.from), Date.parse(range.to)];
      // The empty ends make the small overview under the chart cover the same dates as the chart.
      const over = (series: Series, value: (p: Series["points"][number]) => number | null) => [
        [from, null],
        ...series.points.map((p) => [Date.parse(p.t), value(p)]),
        [to, null],
      ];
      const unit = (s?: Series) => (s ? unitLabel(s.unit) : "");
      const days = timeAxis(c);
      const time = (index: number, labels: boolean) => ({
        ...days,
        gridIndex: index,
        min: from,
        max: to,
        axisLabel: { ...days.axisLabel, show: labels },
      });
      const value = (p: Series["points"][number]) => p.value ?? null;
      const height = (index: number, label: string, top?: number) => ({
        type: "value",
        gridIndex: index,
        name: label,
        scale: true,
        ...(top && { max: top }),
        ...axis(c),
      });
      const cut = visible.has("raw") ? cutOff(raw, split ? [] : [calibrated, reference]) : null;
      const plain = { type: "line", symbol: "none", connectNulls: false };
      const colored = (color: string, width: number, dash?: number[]) => ({
        lineStyle: { width, color, ...(dash && { type: dash }) },
        itemStyle: { color },
      });
      const series: object[] = [];

      if (calibrated && visible.has("calibrated")) {
        const band = { ...plain, stack: "band", silent: true, lineStyle: { width: 0 } };
        const width = (p: Series["points"][number]) =>
          p.hi != null && p.lo != null ? p.hi - p.lo : null;
        series.push(
          { ...band, name: "lo", data: over(calibrated, (p) => p.lo ?? null) },
          {
            ...band,
            name: "range",
            areaStyle: { color: c.calibrated, opacity: 0.2 },
            data: over(calibrated, width),
          },
        );
      }
      if (raw && visible.has("raw")) {
        const at = { xAxisIndex: split ? 1 : 0, yAxisIndex: split ? 1 : 0 };
        series.push(
          { ...plain, ...at, name: LABEL.raw, data: over(raw, value), ...colored(c.raw, 1.2) },
          {
            ...at,
            type: "scatter",
            name: "Flagged",
            symbolSize: 6,
            itemStyle: { color: c.warning, borderColor: c.surface, borderWidth: 1 },
            data: raw.points
              .filter((p) => p.value != null && (p.flag === 1 || p.flag === 2))
              .filter((p) => !cut?.tall.has(p.t))
              .map((p) => [Date.parse(p.t), p.value, p.flag]),
          },
          {
            ...at,
            type: "scatter",
            name: "Flagged",
            symbol: "triangle",
            symbolSize: 9,
            symbolOffset: [0, 6],
            itemStyle: { color: c.warning },
            label: {
              show: true,
              position: "right",
              distance: 6,
              offset: [0, 6],
              color: c.muted,
              fontSize: 11,
              formatter: ({ value }: { value: number[] }) => `${number(value[3])}, unusual`,
            },
            data: raw.points
              .filter((p) => cut?.tall.has(p.t))
              .map((p) => [Date.parse(p.t), cut?.top, p.flag, p.value]),
          },
        );
      }
      if (reference && visible.has("reference"))
        series.push({
          ...plain,
          name: LABEL.reference,
          data: over(reference, value),
          ...colored(c.reference, 1.5, [5, 3]),
        });
      if (calibrated && visible.has("calibrated"))
        series.push({
          ...plain,
          name: LABEL.calibrated,
          data: over(calibrated, value),
          ...colored(c.calibrated, 2),
        });

      const grid = { left: 52, right: 16, top: 28, bottom: 64 };
      return {
        grid: split
          ? [
              { ...grid, bottom: undefined, height: "50%" },
              { ...grid, top: "70%" },
            ]
          : [grid],
        xAxis: split ? [time(0, false), time(1, true)] : [time(0, true)],
        yAxis: split
          ? [height(0, unit(calibrated ?? reference)), height(1, unit(raw), cut?.top)]
          : [height(0, unit(main), cut?.top)],
        axisPointer: { link: [{ xAxisIndex: "all" }] },
        tooltip: { trigger: "axis", ...tooltip(c), formatter: describe },
        toolbox: {
          right: 12,
          top: -4,
          itemSize: 13,
          iconStyle: { borderColor: c.muted },
          feature: {
            dataZoom: {
              yAxisIndex: "none",
              title: { zoom: "Drag to zoom", back: "Undo zoom" },
            },
          },
        },
        dataZoom: [
          {
            type: "inside",
            xAxisIndex: "all",
            zoomOnMouseWheel: "ctrl",
            moveOnMouseMove: false,
            moveOnMouseWheel: false,
            preventDefaultMouseMove: false,
          },
          {
            type: "slider",
            xAxisIndex: "all",
            height: 22,
            bottom: 12,
            borderColor: c.border,
            fillerColor: `${c.calibrated}22`,
            backgroundColor: "transparent",
            dataBackground: { lineStyle: { color: c.muted }, areaStyle: { color: c.surface2 } },
            handleStyle: { color: c.surface2, borderColor: c.muted },
            moveHandleStyle: { color: c.border },
            textStyle: { color: c.muted, fontSize: 10 },
            labelFormatter: (v: number) => dayMonth(v),
          },
        ],
        series,
      };
    },
    [data, split, shownKey, main, range.from, range.to],
  );

  const table = () => {
    const rows = new Map<string, Partial<Record<Key, string>>>();
    for (const key of keys)
      for (const p of data[key]?.points ?? []) {
        if (p.value == null) continue;
        const range = p.lo != null && p.hi != null ? ` (${number(p.lo)}–${number(p.hi)})` : "";
        rows.set(p.t, { ...rows.get(p.t), [key]: number(p.value) + range });
      }
    return {
      head: ["Time (UTC)", ...keys.map((k) => `${LABEL[k]}, ${unitLabel(data[k]?.unit ?? "")}`)],
      rows: [...rows]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([t, row]) => [t.slice(0, 16).replace("T", " "), ...keys.map((k) => row[k] ?? "–")]),
    };
  };

  return (
    <Chart
      option={option}
      label={`${name} over time: ${keys.map((k) => LABEL[k].toLowerCase()).join(", ")}`}
      table={table}
      className={split ? "h-[460px]" : "h-[360px]"}
      legend={<Legend items={items} />}
      exportName={name}
    />
  );
}
