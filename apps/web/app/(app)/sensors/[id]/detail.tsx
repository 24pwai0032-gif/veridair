"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { SeriesChart } from "@/components/charts/series-chart";
import { CalibrationCard } from "@/components/sensor/calibration-card";
import { DayStrip } from "@/components/sensor/day-strip";
import { DriftList } from "@/components/sensor/drift-list";
import { Age } from "@/components/ui/age";
import { calibratable, CategoryNow, Reading, SensorState, useStandard } from "@/components/ui/air";
import {
  ButtonLink,
  Empty,
  Failure,
  Loaded,
  PageHeader,
  Panel,
  Skeleton,
} from "@/components/ui/primitives";
import { ago, POLLUTANTS } from "@/lib/format";
import { q, type Sensor } from "@/lib/queries";
import { useScope } from "@/lib/scope";
import { useCanEdit } from "@/lib/session";

export function SensorDetail({ id }: { id: string }) {
  const { indexCode } = useStandard();
  const sensor = useQuery(q.sensor(id, indexCode));
  return (
    <Loaded
      query={sensor}
      skeleton={
        <div className="grid gap-5">
          <Skeleton className="h-14 w-72" />
          <Skeleton className="h-16" />
          <Skeleton className="h-[480px]" />
        </div>
      }
    >
      {(data) => <Detail sensor={data} />}
    </Loaded>
  );
}

function Detail({ sensor }: { sensor: Sensor }) {
  const { range, standard, href } = useScope();
  const canEdit = useCanEdit();
  const calibrations = useQuery(q.calibrations(sensor.id));
  const drift = useQuery(q.drift(sensor.id));
  const days = useQuery(q.days(sensor.id, range, standard));
  const network = useQuery(q.sensors(useStandard().indexCode));
  const possible = calibratable(network.data)(sensor);
  const active = calibrations.data?.find((c) => c.status === "active");
  const about = [sensor.site_name, POLLUTANTS[sensor.pollutant], sensor.vendor, sensor.model];

  return (
    <div className="grid gap-5">
      <PageHeader title={sensor.name} lead={about.filter(Boolean).join(" · ")}>
        {possible && canEdit && (
          <ButtonLink
            href={href(`/calibration?sensor=${sensor.id}`)}
            icon="calibration"
            variant={active && !sensor.drifting ? "secondary" : "primary"}
          >
            {active ? "Recalibrate" : "Calibrate"}
          </ButtonLink>
        )}
      </PageHeader>

      <div className="glass flex flex-wrap items-center gap-x-10 gap-y-3 rounded-md px-5 py-4">
        <Reading sensor={sensor} large />
        <CategoryNow sensor={sensor} />
        <SensorState sensor={sensor} />
        {sensor.latest && (
          <span className="text-muted text-xs sm:ml-auto">
            Newest reading <Age at={sensor.latest.ts} />
          </span>
        )}
        {sensor.feed && <p className="text-muted w-full text-xs">{source(sensor)}</p>}
      </div>

      <Panel title={`Readings, ${range.label.toLowerCase()}`}>
        <Readings sensor={sensor} referenceId={active?.reference_sensor_id} />
        {/* As far from the edges as the chart's own axis. */}
        <div className="mt-3 pr-4 pl-[52px]">
          <Loaded query={days} skeleton={<Skeleton className="h-10" />}>
            {(list) => <DayStrip days={list} range={range} />}
          </Loaded>
        </div>
      </Panel>

      {!sensor.is_reference && (
        <div className="grid items-start gap-5 lg:grid-cols-2">
          <Panel title="Calibration">
            <Loaded query={calibrations} skeleton={<Skeleton className="h-96" />}>
              {() =>
                active ? (
                  <CalibrationCard calibration={active} />
                ) : (
                  <Empty title="Not calibrated yet">
                    Low-cost sensors react to heat and humidity as well as pollution.{" "}
                    {possible
                      ? "Calibrate this one against a reference at the same site to correct it, and to see how sure each reading is."
                      : `This network has no reference that measures ${POLLUTANTS[sensor.pollutant]}, so nobody can say how far off this one is.`}
                  </Empty>
                )
              }
            </Loaded>
          </Panel>
          <Panel title="Drift history" flush>
            <Loaded query={drift} skeleton={<Skeleton className="m-4 h-40" />}>
              {(events) => <DriftList events={events} checked={Boolean(sensor.calibration_id)} />}
            </Loaded>
          </Panel>
        </div>
      )}
    </div>
  );
}

/** Where new readings come from, and what was done to them before they got here. */
function source({ feed, is_reference, vendor }: Sensor): string {
  if (feed === "openaq") return "New readings come from OpenAQ every hour.";
  if (is_reference)
    return "This is an official monitor. New readings come from AirGradient’s open map every hour.";
  const often = "New readings come from AirGradient’s open map every 15 minutes";
  return vendor === "AirGradient"
    ? `${often}, already corrected for humidity with US EPA’s formula.`
    : `${often}.`;
}

function Readings({ sensor, referenceId }: { sensor: Sensor; referenceId?: string }) {
  const { range } = useScope();
  const raw = useQuery(q.series(sensor.id, range, false));
  const calibrated = useQuery({
    ...q.series(sensor.id, range, true),
    enabled: Boolean(sensor.calibration_id),
  });
  const reference = useQuery({
    ...q.series(referenceId ?? "", range, false),
    enabled: Boolean(referenceId),
  });
  const data = useMemo(
    () =>
      sensor.is_reference
        ? { reference: raw.data }
        : { raw: raw.data, calibrated: calibrated.data, reference: reference.data },
    [sensor.is_reference, raw.data, calibrated.data, reference.data],
  );

  if (raw.error) return <Failure error={raw.error} retry={() => void raw.refetch()} />;
  if (!raw.data || (sensor.calibration_id && calibrated.isPending))
    return <Skeleton className="h-[404px]" />;
  if (!raw.data.points.length)
    return (
      <Empty title="No readings in these dates">
        {sensor.latest
          ? `The newest reading is from ${ago(sensor.latest.ts)}. Choose other dates to see it.`
          : "This sensor has never reported."}
      </Empty>
    );
  return <SeriesChart name={sensor.name} data={data} range={range} />;
}
