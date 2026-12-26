"use client";

import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, type ReactNode } from "react";
import { SeriesChart } from "@/components/charts/series-chart";
import { CalibrationCard } from "@/components/sensor/calibration-card";
import { DayStrip } from "@/components/sensor/day-strip";
import { DriftList } from "@/components/sensor/drift-list";
import { Age } from "@/components/ui/age";
import {
  calibratable,
  CategoryNow,
  RangeLine,
  SensorState,
  useSites,
  useStandard,
} from "@/components/ui/air";
import { ButtonLink, Empty, Failure, Loaded, Panel, Skeleton } from "@/components/ui/primitives";
import { PlaceRow, Places } from "@/components/world/places";
import { scene } from "@/components/world/scene";
import { usePlaces } from "@/components/world/use-places";
import { ago, number, POLLUTANTS, unitLabel } from "@/lib/format";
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
        <div className="grid min-h-lvh content-start gap-5">
          <div className="grid content-start gap-5 pt-6 lg:min-h-[max(26rem,calc(66svh-5rem))]">
            <Skeleton className="h-16 w-72" />
            <Skeleton className="h-24 w-56" />
          </div>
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

  return (
    <div className="grid gap-5 *:relative *:z-1 *:first:z-0">
      <Hero sensor={sensor}>
        {possible && canEdit && (
          <ButtonLink
            href={href(`/calibration?sensor=${sensor.id}`)}
            icon="calibration"
            variant={active && !sensor.drifting ? "secondary" : "primary"}
            className="backdrop-blur-md"
          >
            {active ? "Recalibrate" : "Calibrate"}
          </ButtonLink>
        )}
      </Hero>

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

const NONE: Sensor[] = [];

/** The sensor's newest reading, in front of the place where it stands. Its neighbours are a click away. */
function Hero({ sensor, children }: { sensor: Sensor; children: ReactNode }) {
  const { indexCode } = useStandard();
  const { href } = useScope();
  const router = useRouter();
  const network = useQuery(q.sensors(indexCode));
  const sites = useSites(network.data ?? NONE);
  const labels = {
    places: usePlaces(network.data ?? NONE),
    picked: sensor.site_id,
    onPick(site: string) {
      const there = sites.find((s) => s.site.id === site)?.worst;
      if (there && site !== sensor.site_id) router.push(href(`/sensors/${there.id}`));
    },
  };
  useEffect(() => scene.set({ picked: sensor.site_id }), [sensor.site_id]);
  useEffect(() => () => scene.set({ picked: null }), []);
  const { latest } = sensor;
  const about = [sensor.site_name, POLLUTANTS[sensor.pollutant], sensor.vendor, sensor.model];
  return (
    <section className="relative min-h-[calc(86svh-8rem)] pb-56 lg:min-h-[max(26rem,calc(66svh-5rem))] lg:pb-0">
      <Places {...labels} sparse />
      <div
        data-clear="lines"
        className="pointer-events-none relative z-1 grid max-w-md justify-items-start gap-5 pt-2 md:pt-6 [&_a]:pointer-events-auto"
      >
        <div>
          <h1 className="halo text-3xl leading-[1.05] font-light lg:text-4xl">{sensor.name}</h1>
          <p className="halo mt-3 text-base">{about.filter(Boolean).join(" · ")}</p>
        </div>
        <div className="halo">
          {latest ? (
            <p>
              <span className="num text-5xl leading-none font-extralight tracking-tight">
                {number(latest.value)}
              </span>
              <span className="ml-2 text-base">{unitLabel(sensor.unit)}</span>
              {latest.lo != null && latest.hi != null && (
                <RangeLine
                  low={latest.lo}
                  value={latest.value}
                  high={latest.hi}
                  className="mt-3 max-w-60"
                />
              )}
            </p>
          ) : (
            <p className="text-xl font-light">No readings yet</p>
          )}
        </div>
        <div className="halo flex flex-wrap items-center gap-x-6 gap-y-2">
          <CategoryNow sensor={sensor} />
          <SensorState sensor={sensor} />
          {latest && (
            <span className="text-xs">
              Newest reading <Age at={latest.ts} />
            </span>
          )}
        </div>
        {sensor.feed && <p className="halo text-xs">{source(sensor)}</p>}
        {children}
      </div>
      <PlaceRow
        {...labels}
        className="absolute max-lg:-inset-x-4 max-lg:bottom-20 max-lg:px-4 lg:top-6 lg:right-0 lg:max-w-[calc(100%-29rem)]"
      />
    </section>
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
