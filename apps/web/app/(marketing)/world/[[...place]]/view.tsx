"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { CategoryMark, RangeLine } from "@/components/ui/air";
import { Icon } from "@/components/ui/icons";
import { LiveBadge } from "@/components/ui/live-badge";
import { Button, cx, Failure, Panel, Skeleton } from "@/components/ui/primitives";
import { GlobeView } from "@/components/world/globe-view";
import { PlaceRow, Places } from "@/components/world/places";
import { type Place as Column, scene, tallOf, useFlat } from "@/components/world/scene";
import { PlaceSearch } from "@/components/world/search";
import { ApiError } from "@/lib/api/client";
import { useNow } from "@/lib/clock";
import { ago } from "@/lib/format";
import { prefersStill } from "@/lib/graphics";
import { type Judged, lastDay, type Modelled, rough, spreadOut } from "@/lib/world/air";
import { categoryOf } from "@/lib/world/bands";
import { cityOf, countryName, FIRST, idIn, linkTo, type Place } from "@/lib/world/places";
import { world } from "@/lib/world/queries";
import type { LiveSensor } from "@/lib/world/types";
import { basisOf, distance, shorten } from "@/lib/world/words";
import { Cities } from "./cities";
import { Sources } from "./sources";
import { Sensors } from "./sensors";
import { Sure } from "./sure";
import { Week } from "./week";

const NOBODY: LiveSensor[] = [];

/** The place in the link. Only its number counts, and most cities come with the app. */
function usePlace() {
  const linked = idIn(usePathname().split("/")[2]);
  // Somebody picked it on another page, and the link follows.
  const [visit, setVisit] = useState(() => scene.visit);
  if (visit && linked) setVisit(null);
  useEffect(() => {
    scene.visit = null;
    if (visit && !linked) history.replaceState(null, "", linkTo(visit));
  }, [visit, linked]);
  const id = linked ?? visit?.id ?? FIRST.id;
  const packed = cityOf(id);
  const looked = useQuery({
    ...world.place(id),
    enabled: !packed,
    initialData: visit?.id === id ? visit : undefined,
  });
  const unknown = !packed && looked.error ? { error: looked.error, retry: looked.refetch } : null;
  return { id, place: packed ?? looked.data, unknown };
}

/** An estimate has no sensor to stand for, so its column is empty and stands in the town's middle. */
function estimateOf({ lat, lon }: Place, { value, category }: Judged): Column {
  const name = "estimated";
  const label = `${rough(value)} µg/m³, ${category.label}, by the air model`;
  const look = { tall: tallOf(value, 0) * 0.5, color: category.color, alert: false, hollow: true };
  return { id: "estimate", name, lat, lon, value, text: rough(value), label, ...look };
}

/** The sensors as columns of light. Only a few that stand apart get a label. */
function useColumns(sensors: LiveSensor[], picked: string | null, now: number) {
  const columns = useMemo(() => {
    const highest = Math.max(0, ...sensors.map((s) => s.latest));
    return sensors.map((s): Column & { sensor: LiveSensor } => {
      const { label, color } = categoryOf(s.latest);
      return {
        id: `${s.id}`,
        name: shorten(s.name),
        lat: s.lat,
        lon: s.lon,
        value: s.latest,
        text: rough(s.latest),
        // They leave some room below the globe.
        tall: tallOf(s.latest, highest) * 0.5,
        color,
        alert: false,
        label: `${rough(s.latest)} µg/m³, ${label}`,
        sensor: s,
      };
    });
  }, [sensors]);
  const labels = useMemo(() => {
    const shown = new Set(spreadOut(sensors, 7).map((s) => `${s.id}`));
    if (picked) shown.add(picked);
    return columns.filter((column) => shown.has(column.id));
  }, [columns, sensors, picked]);
  return {
    columns,
    labels: labels.map(({ sensor, ...column }) =>
      column.id === picked
        ? {
            ...column,
            name: `${sensor.name}, ${distance(sensor.km)} away, ${ago(sensor.measured_at, now)}`,
          }
        : column,
    ),
  };
}

export function WorldPage() {
  const client = useQueryClient();
  const clock = useNow();
  const { id, place, unknown } = usePlace();
  const asked = place ?? FIRST;
  const air = useQuery({ ...world.air(asked), enabled: Boolean(place) });
  const model = useQuery({ ...world.model(asked), enabled: Boolean(place) });
  const everywhere = useQuery(world.now());

  // The number appears once, and not first without the sensors and then with them.
  const known = Boolean(place) && !air.isPending && !model.isPending;
  const now = useMemo(
    () => (known ? lastDay(asked, air.data, model.data, clock) : null),
    [known, asked, air.data, model.data, clock],
  );
  const sensors = (place && air.data?.sensors) || NOBODY;
  const [choice, setChoice] = useState({ place: 0, sensor: "" });
  const picked = choice.place === id && choice.sensor ? choice.sensor : null;
  const pick = useCallback(
    (sensor: string) =>
      setChoice((old) => ({ place: id, sensor: old.sensor === sensor ? "" : sensor })),
    [id],
  );
  const measured = useColumns(sensors, picked, clock);
  // Without the sensors' answer nobody knows whether there are any.
  const estimate = useMemo(
    () =>
      place && now?.kind === "model" && air.data?.found === 0 ? [estimateOf(place, now)] : null,
    [place, now, air.data],
  );
  const { columns, labels } = estimate ? { columns: estimate, labels: estimate } : measured;
  const flat = useFlat();

  const lost = Boolean(unknown);
  useEffect(() => {
    if (place || lost) scene.set({ home: place ?? FIRST, places: columns });
  }, [place, lost, columns]);
  useEffect(() => scene.set({ dust: now?.value ?? null, picked }), [now?.value, picked]);
  useEffect(() => () => scene.set({ home: null, places: null, dust: null, picked: null }), []);
  useEffect(() => {
    if (!place) return;
    const name = [place.name, countryName(place.country)].filter(Boolean).join(", ");
    document.title = `Air in ${name} · Veridair`;
  }, [place]);

  const top = useCallback(
    () => scrollTo({ top: 0, behavior: prefersStill() ? "auto" : "smooth" }),
    [],
  );
  const go = useCallback(
    (next: Place) => {
      client.setQueryData(world.place(next.id).queryKey, next);
      if (next.id !== id) history.pushState(null, "", linkTo(next));
      top();
    },
    [client, id, top],
  );

  return (
    <main className="flex-1 pb-16">
      <section className="relative overflow-x-clip">
        <Places places={labels} picked={picked} onPick={pick} />
        <div className="pointer-events-none relative z-1 mx-auto max-w-7xl px-5">
          <div className="flex min-h-[calc(100svh-4.5rem)] flex-col pt-2 pb-8 *:pointer-events-auto lg:pt-6">
            <PlaceSearch near={asked} onPick={go} className="z-10 w-full max-w-md" />
            {unknown ? (
              <Unknown {...unknown} />
            ) : (
              <Headline
                place={place}
                now={now}
                model={model.data}
                clock={clock}
                there={air.data?.found}
                missing={air.error ?? null}
                failed={known && !now}
                retry={() => void Promise.all([air.refetch(), model.refetch()])}
              >
                <PlaceRow
                  places={labels}
                  picked={picked}
                  onPick={pick}
                  className="max-lg:-mx-5 max-lg:px-5 lg:absolute lg:right-5 lg:bottom-6 lg:max-w-[min(42rem,60%)]"
                />
              </Headline>
            )}
            {columns.length > 0 && (
              <p className="halo mt-auto max-w-[17rem] pt-6 text-xs max-lg:hidden">
                {estimate
                  ? `Nobody measures here, so the ${flat ? "number" : "empty column"} is an estimate.`
                  : flat
                    ? "Each number is the latest reading of a live sensor, as it comes."
                    : "Each column is a live sensor with its latest reading, as it comes."}
                {!flat && " Drag to look around."}
              </p>
            )}
          </div>
          <GlobeView
            place={asked}
            now={everywhere.data}
            onPick={go}
            beside
            className="pointer-events-auto lg:absolute lg:top-0 lg:right-5 lg:w-[min(30vw,27rem,calc(55svh-4.6rem))]"
          />
        </div>
      </section>
      <div className="relative z-1 mx-auto mt-6 grid max-w-7xl grid-cols-[minmax(0,1fr)] items-start gap-5 px-5 lg:mt-0 lg:grid-cols-12">
        {place && now ? (
          <>
            <Sure place={place} now={now} everywhere={everywhere.data} className="lg:col-span-12" />
            <Week
              place={place}
              now={now}
              air={air.data}
              model={model.data}
              clock={clock}
              className="lg:col-span-7"
            />
            <Sensors
              place={place}
              air={air}
              used={now.used}
              everywhere={everywhere.data}
              picked={picked}
              clock={clock}
              onPick={(sensor) => {
                pick(sensor);
                top();
              }}
              className="lg:col-span-5"
            />
          </>
        ) : (
          !unknown && !known && <Waiting />
        )}
        <Cities everywhere={everywhere} here={id} onPick={go} className="lg:col-span-12" />
        <Sources className="lg:col-span-12" />
      </div>
    </main>
  );
}

/** The place's panels until its answers are here. The cities below them stay where they are. */
const Waiting = () => (
  <>
    <Panel title="How sure is this number?" className="lg:col-span-12">
      <Skeleton className="h-168 md:h-136 lg:h-70" />
    </Panel>
    <Panel title="The past week, and the next four days" className="lg:col-span-7">
      <Skeleton className="h-75 lg:h-80" />
    </Panel>
    <Panel title="Who measures here" className="lg:col-span-5">
      <Skeleton className="h-133 md:h-109" />
    </Panel>
  </>
);

/** The link's number belongs to no place, or the place search can't tell. */
function Unknown({ error, retry }: { error: Error; retry: () => unknown }) {
  const none = error instanceof ApiError && error.status >= 400 && error.status < 500;
  return (
    <div data-clear className="halo mt-8 max-w-md self-start">
      <h1 className="text-3xl leading-tight font-light">
        {none ? "Unknown place" : "This place can’t be looked up"}
      </h1>
      <p className="mt-3 text-base">
        {none ? "This link leads to no town that we know." : error.message} Search for a name, or
        pick a city from the table.
      </p>
      {!none && (
        <Button className="mt-4" onClick={() => void retry()}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** Short names are set large. A long word must still fit on a phone. */
function sizeOf(name: string) {
  const longest = Math.max(...name.split(/[\s-]/).map((word) => word.length));
  const large = name.length < 10 ? "lg:text-5xl" : name.length < 17 ? "lg:text-4xl" : "lg:text-3xl";
  return cx(longest < 13 ? "text-3xl" : "text-2xl wrap-anywhere", large);
}

function Headline({
  place,
  now,
  model,
  clock,
  there,
  missing,
  failed,
  retry,
  children,
}: {
  place: Place | undefined;
  now: Judged | null;
  model: Modelled | undefined;
  clock: number;
  /** How many live sensors are near. */
  there: number | undefined;
  /** Why there are no sensors, if they couldn't be asked. */
  missing: Error | null;
  failed: boolean;
  retry: () => void;
  /** What stands in the valley's room where there is no 3D. */
  children: ReactNode;
}) {
  const newest = Math.max(0, ...(now?.used ?? []).map((u) => Date.parse(u.sensor.measured_at)));
  const [low, high] = now ? [rough(now.low), rough(now.high)] : ["", ""];
  return (
    <>
      <div
        data-clear
        className="halo mt-5 grid justify-items-start gap-3 self-start lg:mt-8 lg:gap-4"
      >
        <div>
          {place ? (
            <h1 className={cx("leading-[1.02] font-light lg:max-w-[48vw]", sizeOf(place.name))}>
              {place.name}
            </h1>
          ) : (
            <Skeleton className="h-12 w-56 lg:h-24" />
          )}
          <p className="mt-1 min-h-5">
            {place && [place.region, countryName(place.country)].filter(Boolean).join(", ")}
            {model && clock > 0 && (
              <>, {new Date(clock + model.offset).toISOString().slice(11, 16)} local time</>
            )}
          </p>
        </div>
        {!failed && (
          <>
            <div>
              <div className="flex items-baseline gap-2">
                {now ? (
                  <span className="num text-4xl leading-none font-light">{rough(now.value)}</span>
                ) : (
                  <Skeleton className="mb-2.5 h-13.5 w-28" />
                )}
                <span>µg/m³ of fine dust</span>
              </div>
              <div className="mt-2 flex min-h-7 items-center gap-2.5 text-lg leading-snug">
                {now ? (
                  <>
                    <CategoryMark category={now.category} size={14} /> {now.category.label}
                  </>
                ) : (
                  <Skeleton className="h-6 w-44" />
                )}
              </div>
            </div>
            <div className="w-72">
              {now ? (
                <RangeLine low={Number(low)} value={now.value} high={Number(high)} />
              ) : (
                <Skeleton className="h-9.25" />
              )}
            </div>
          </>
        )}
      </div>
      {/* On a small screen the valley shows between the number and what it means. */}
      <div className="pointer-events-none! grid min-h-40 grow content-center lg:contents">
        {children}
      </div>
      <div
        data-clear
        className="halo max-lg:dimmed grid min-h-34 max-w-88 content-end justify-items-start gap-2.5 self-start lg:mt-2 lg:content-start"
      >
        {failed ? (
          <div className="glass rounded-md px-5 py-1">
            <Failure
              error={new Error("Neither the sensors nor the air model can be reached right now.")}
              retry={retry}
            />
          </div>
        ) : now ? (
          <>
            <p>
              {now.kind === "monitors" ? "Another" : "An"} official monitor here would read between{" "}
              {low} and {high}, nine times out of ten.
            </p>
            <p>
              {basisOf(now, there)}, averaged over the last 24 hours.
              {missing && ` ${missing.message}`}
            </p>
            <p className="flex flex-wrap items-center gap-x-5 gap-y-1">
              {newest > 0 && <LiveBadge newest={newest} />}
              <a
                href="#sure"
                className="text-link inline-flex items-center gap-1.5 underline-offset-4 hover:underline"
              >
                How sure is this? <Icon name="arrow" size={15} className="rotate-90" />
              </a>
            </p>
          </>
        ) : (
          place && <p key="asking">Asking the sensors around {place.name}.</p>
        )}
      </div>
      <p role="status" className="sr-only">
        {place && now && `${place.name}: ${rough(now.value)} µg/m³, ${now.category.label}`}
      </p>
    </>
  );
}
