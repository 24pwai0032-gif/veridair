"use client";

import type { EChartsCoreOption, EChartsType } from "echarts/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTheme } from "@/components/shell/theme";
import { IconButton, Skeleton, cx } from "@/components/ui/primitives";

export type Palette = Record<
  | "text"
  | "muted"
  | "border"
  | "surface"
  | "surface2"
  | "calibrated"
  | "reference"
  | "raw"
  | "danger"
  | "warning"
  | "link"
  | "heat",
  string
>;

function palette(): Palette {
  const css = getComputedStyle(document.documentElement);
  const read = (name: string) => css.getPropertyValue(name).trim();
  return {
    text: read("--text"),
    muted: read("--muted"),
    border: read("--border"),
    surface: read("--solid"),
    surface2: read("--solid-2"),
    calibrated: read("--chart-calibrated"),
    reference: read("--chart-reference"),
    raw: read("--chart-raw"),
    danger: read("--danger"),
    warning: read("--warning"),
    link: read("--link"),
    heat: read("--chart-heat"),
  };
}

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export type Table = { head: string[]; rows: (string | number)[][] };

/**
 * A chart with a table behind the same button on every chart, for screen readers and for anyone who
 * wants the numbers. `option` gets the theme's colours; memoize it, because a new function redraws.
 */
export function Chart({
  option,
  label,
  table,
  className = "h-72",
  legend,
  exportName,
}: {
  option: (colors: Palette) => EChartsCoreOption;
  label: string;
  table: () => Table;
  className?: string;
  legend?: ReactNode;
  exportName?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);
  const drawn = useRef(false);
  const theme = useTheme();
  const [ready, setReady] = useState(false);
  const [asTable, setAsTable] = useState(false);

  useEffect(() => {
    if (asTable) return;
    let gone = false;
    let observer: ResizeObserver | undefined;
    void import("@/lib/echarts").then(({ init }) => {
      if (gone || !box.current) return;
      const instance = init(box.current);
      chart.current = instance;
      observer = new ResizeObserver(() => instance.resize());
      observer.observe(box.current);
      setReady(true);
    });
    return () => {
      gone = true;
      observer?.disconnect();
      chart.current?.dispose();
      chart.current = null;
      setReady(false);
    };
  }, [asTable]);

  useEffect(() => {
    if (!ready || !chart.current) return;
    const colors = palette();
    chart.current.setOption(
      {
        // A canvas can't read CSS variables, so it is given the resolved name.
        textStyle: {
          fontFamily: getComputedStyle(document.body).fontFamily,
          color: colors.muted,
        },
        // Lines draw in once. After that, updates are instant.
        animation: !drawn.current && !still(),
        animationDuration: 600,
        ...option(colors),
      },
      { notMerge: true },
    );
    drawn.current = true;
  }, [ready, option, theme]);

  function save() {
    const url = chart.current?.getDataURL({
      type: "png",
      pixelRatio: 3,
      backgroundColor: palette().surface,
    });
    if (url)
      Object.assign(document.createElement("a"), {
        href: url,
        download: `${exportName}.png`,
      }).click();
  }

  return (
    <figure className="min-w-0">
      <div className="mb-2 flex min-h-9 items-center justify-between gap-3">
        <div className="min-w-0">{legend}</div>
        <div className="flex">
          {exportName && !asTable && (
            <IconButton icon="download" label="Save as PNG" onClick={save} />
          )}
          <IconButton
            icon={asTable ? "chart" : "table"}
            label={asTable ? "Show the chart" : "Show as a table"}
            onClick={() => setAsTable(!asTable)}
          />
        </div>
      </div>
      {asTable ? (
        <DataTable table={table()} label={label} className={className} />
      ) : (
        <div className={cx("relative", className)}>
          {!ready && <Skeleton className="absolute inset-0" />}
          <div ref={box} role="img" aria-label={label} className="size-full" />
        </div>
      )}
    </figure>
  );
}

function DataTable({
  table,
  label,
  className,
}: {
  table: Table;
  label: string;
  className?: string;
}) {
  return (
    <div className={cx("overflow-auto", className)} tabIndex={0}>
      <table className="w-full text-left text-xs">
        <caption className="sr-only">{label}</caption>
        <thead className="bg-solid text-muted sticky top-0">
          <tr>
            {table.head.map((h) => (
              <th key={h} scope="col" className="py-1.5 pr-4 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="num">
          {table.rows.map((row, i) => (
            <tr key={i} className="border-t">
              {row.map((cell, j) => (
                <td key={j} className="py-1 pr-4 whitespace-nowrap">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type LegendItem = {
  key: string;
  label: string;
  color: string;
  dashed?: boolean;
  dot?: boolean;
  on?: boolean;
  toggle?: () => void;
};

export function Legend({ items }: { items: LegendItem[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {items.map((item) => {
        const body = (
          <>
            <svg aria-hidden width="18" height="8">
              {item.dot ? (
                <circle cx="9" cy="4" r="3" fill={item.color} />
              ) : (
                <line
                  x1="0"
                  x2="18"
                  y1="4"
                  y2="4"
                  stroke={item.color}
                  strokeWidth="2.5"
                  strokeDasharray={item.dashed ? "4 3" : undefined}
                />
              )}
            </svg>
            {item.label}
          </>
        );
        return (
          <li key={item.key}>
            {item.toggle ? (
              <button
                type="button"
                aria-pressed={item.on}
                onClick={item.toggle}
                className={cx(
                  "flex min-h-6 items-center gap-1.5",
                  item.on ? "text-text" : "text-muted line-through opacity-70",
                )}
              >
                {body}
              </button>
            ) : (
              <span className="text-muted flex min-h-6 items-center gap-1.5">{body}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Shared axis and tooltip styling. */
export const axis = (c: Palette) => ({
  axisLine: { lineStyle: { color: c.border } },
  axisTick: { show: false },
  axisLabel: { color: c.muted, fontSize: 11, hideOverlap: true },
  splitLine: { lineStyle: { color: c.border, opacity: 0.6 } },
  nameTextStyle: { color: c.muted, fontSize: 11 },
});
/** Every day label names its month: a chart may lie within one month. */
export const timeAxis = (c: Palette) => {
  const shared = axis(c);
  const formatter = { month: "{d} {MMM}", day: "{d} {MMM}" };
  return {
    type: "time",
    ...shared,
    axisLabel: { ...shared.axisLabel, formatter },
    splitLine: { show: false },
  };
};
export const tooltip = (c: Palette) => ({
  backgroundColor: c.surface2,
  borderColor: c.border,
  textStyle: { color: c.text, fontSize: 12 },
  confine: true,
});

/** Names come from users, and ECharts tooltips are HTML. */
export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
