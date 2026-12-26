"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { axis, Chart, Legend, timeAxis, tooltip, type Palette } from "@/components/charts/chart";
import { DriftList } from "@/components/sensor/drift-list";
import { useStandard } from "@/components/ui/air";
import { Empty, Loaded, PageHeader, Panel, Select, Skeleton } from "@/components/ui/primitives";
import type { Schemas } from "@/lib/api/client";
import { day, number, roundUp, unitLabel } from "@/lib/format";
import { q, type Sensor } from "@/lib/queries";
import { useScope } from "@/lib/scope";
import { ErrorRibbons } from "./ribbons";

const NONE: Sensor[] = [];

export function DriftPage() {
  const { indexCode } = useStandard();
  const { set } = useScope();
  const sensors = useQuery(q.sensors(indexCode));
  const calibrated = useMemo(
    () => sensors.data?.filter((s) => s.calibration_id) ?? NONE,
    [sensors.data],
  );
  const events = useQuery(q.drift());
  return (
    <div className="grid gap-5">
      <PageHeader
        title="Drift"
        lead="Low-cost sensors age. Calibrated sensors are compared with their reference every night, and you hear about it when the error stays too high for three days."
      />
      {(sensors.isPending || calibrated.length > 0) && (
        <ErrorRibbons
          sensors={calibrated}
          onPick={(id) => set({ sensor: id })}
          className="-mt-6 h-[300px] sm:h-[400px] lg:-mt-24 lg:h-[470px]"
        />
      )}
      <Panel title="Error over time">
        <Loaded query={sensors} skeleton={<Skeleton className="h-80" />}>
          {() => <ErrorOverTime sensors={calibrated} />}
        </Loaded>
      </Panel>
      <Panel title="Alerts" flush>
        <Loaded query={events} skeleton={<Skeleton className="m-4 h-48" />}>
          {(list) => (
            <DriftList events={list} checked={!sensors.data || calibrated.length > 0} named />
          )}
        </Loaded>
      </Panel>
    </div>
  );
}

function ErrorOverTime({ sensors }: { sensors: Sensor[] }) {
  const { params, set } = useScope();
  const wanted = params.get("sensor");
  const sensor =
    sensors.find((s) => s.id === wanted) ?? sensors.find((s) => s.drifting) ?? sensors[0];
  const error = useQuery({ ...q.error(sensor?.id ?? ""), enabled: Boolean(sensor) });
  if (!sensor)
    return (
      <Empty title="No calibrated sensors yet">
        Calibrate a sensor, and its error against the reference is tracked here.
      </Empty>
    );
  return (
    <div className="grid grid-cols-1 gap-3">
      <Select
        aria-label="Sensor"
        value={sensor.id}
        onChange={(event) => set({ sensor: event.target.value })}
        className="w-full sm:w-72"
      >
        {sensors.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
            {s.drifting ? " (drifting)" : ""}
          </option>
        ))}
      </Select>
      <Loaded query={error} skeleton={<Skeleton className="h-80" />}>
        {(data) =>
          data.points.length ? (
            <ErrorChart data={data} name={sensor.name} />
          ) : (
            <Empty title="Not enough readings since calibration">
              The error appears once the sensor and its reference have two more days in common.
            </Empty>
          )
        }
      </Loaded>
    </div>
  );
}

const LINES = [
  { key: "error", label: "Seven-day error", color: "var(--chart-calibrated)" },
  { key: "limit", label: "Alert after three days above", color: "var(--danger)", dashed: true },
];

function ErrorChart({ data, name }: { data: Schemas["ErrorSeriesOut"]; name: string }) {
  const unit = unitLabel(data.unit);
  const option = useMemo(
    () => (c: Palette) => ({
      grid: { left: 52, right: 16, top: 28, bottom: 28 },
      xAxis: timeAxis(c),
      yAxis: {
        type: "value",
        name: unit,
        min: 0,
        max: (v: { max: number }) => roundUp(v.max * 1.1),
        ...axis(c),
      },
      tooltip: {
        trigger: "axis",
        ...tooltip(c),
        formatter: ([hit]: { dataIndex: number }[]) => {
          const point = hit && data.points[hit.dataIndex];
          if (!point) return "";
          const note = point.alert ? "<br/>Too high for three days" : "";
          const limit = `<br/>Alert above ${number(point.threshold)}`;
          return `${day(point.day)}<br/>Error <b>${number(point.rmse)}</b> ${unit}${limit}${note}`;
        },
      },
      series: [
        {
          type: "line",
          symbol: "circle",
          symbolSize: (_: unknown, p: { dataIndex: number }) =>
            data.points[p.dataIndex]?.alert ? 8 : 0,
          showAllSymbol: true,
          lineStyle: { color: c.calibrated, width: 2 },
          itemStyle: { color: c.danger, borderColor: c.surface, borderWidth: 1 },
          data: data.points.map((p) => [p.day, p.rmse]),
        },
        {
          type: "line",
          symbol: "none",
          silent: true,
          lineStyle: { color: c.danger, type: "dashed", width: 1.5 },
          data: data.points.map((p) => [p.day, p.threshold]),
        },
      ],
    }),
    [data, unit],
  );
  const limits = data.points.map((p) => p.threshold);
  return (
    <div>
      <Chart
        option={option}
        label={`Seven-day error of ${name} against its reference`}
        legend={<Legend items={LINES} />}
        exportName={`${name} error`}
        table={() => ({
          head: ["Day", `Error, ${unit}`, `Alert above, ${unit}`, "Alert"],
          rows: data.points.map((p) => [
            p.day,
            number(p.rmse),
            number(p.threshold),
            p.alert ? "Yes" : "No",
          ]),
        })}
      />
      {Math.max(...limits) > Math.min(...limits) * 1.01 && (
        <p className="text-muted mt-2 max-w-[75ch] text-xs">
          The limit rises in weeks with dirtier air, because a healthy particle sensor errs more
          then too.
        </p>
      )}
    </div>
  );
}
