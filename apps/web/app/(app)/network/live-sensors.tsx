"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import {
  Badge,
  Button,
  ButtonLink,
  Empty,
  Failure,
  Field,
  Input,
  Panel,
  Select,
  Skeleton,
} from "@/components/ui/primitives";
import { Stepper } from "@/components/ui/stepper";
import { api, unwrap } from "@/lib/api/client";
import { ago, number, plural } from "@/lib/format";
import { useDataJob } from "@/lib/jobs";
import { q, type Nearby } from "@/lib/queries";
import { useScope } from "@/lib/scope";

const RADII = [10, 25, 50, 100];
const MOST = 20; // the server takes this many at a time

/** Find public sensors around any place in the world and follow them from here. */
export function LiveSensors() {
  const [asked, setAsked] = useState<{ place: string; radius: number } | null>(null);
  const found = useQuery({
    ...q.nearby(asked?.place ?? "", asked?.radius ?? 0),
    enabled: asked !== null,
  });
  return (
    <Panel title="Add live sensors">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          setAsked({ place: String(form.get("place")).trim(), radius: Number(form.get("radius")) });
        }}
      >
        <div className="min-w-48 flex-1 sm:max-w-80">
          <Field label="City or place">
            <Input name="place" required minLength={2} maxLength={80} placeholder="Peshawar" />
          </Field>
        </div>
        <div className="w-28">
          <Field label="Within">
            <Select name="radius" defaultValue={25}>
              {RADII.map((km) => (
                <option key={km} value={km}>
                  {km} km
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Button type="submit" variant="primary" icon="search" disabled={found.isFetching}>
          {found.isFetching ? "Looking" : "Find sensors"}
        </Button>
      </form>
      <p className="text-muted mt-3 max-w-[76ch] text-xs">
        Thousands of public sensors are on AirGradient’s open map, and some official monitors too.
        The ones you add bring up to 90 days of history, and then send a new reading every 15
        minutes. The{" "}
        <Link href="/world" className="text-text underline underline-offset-2">
          world page
        </Link>{" "}
        shows who measures in every city.
      </p>
      {asked && (
        <div className="mt-5 border-t pt-4">
          {found.error ? (
            <Failure error={found.error} retry={() => void found.refetch()} />
          ) : found.data ? (
            <Found key={`${asked.place} ${asked.radius}`} data={found.data} radius={asked.radius} />
          ) : (
            <Skeleton className="h-56" />
          )}
        </div>
      )}
    </Panel>
  );
}

function Found({ data, radius }: { data: Nearby; radius: number }) {
  const { job, error, jobId, setJobId, busy } = useDataJob("nearby");
  const { href } = useScope();
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const add = useMutation({
    mutationFn: (location_ids: number[]) =>
      unwrap(
        api.POST("/v1/connectors/airgradient", {
          body: { location_ids, timezone: data.timezone, days: 90 },
        }),
      ),
    onSuccess: ({ job_id }) => {
      setJobId(job_id);
      setChosen(new Set());
    },
  });
  const free = data.sensors.filter((s) => !s.linked);
  const nearest = free.slice(0, MOST).map((s) => s.location_id);
  const toggle = (id: number) =>
    setChosen((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  if (!data.total)
    return (
      <Empty title={`No sensor within ${radius} km of ${data.place}`}>
        None has sent a reading in the last day. Try a wider circle or a larger city nearby.
      </Empty>
    );
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        add.mutate([...chosen]);
      }}
    >
      <p role="status">
        <b className="font-medium">{plural(data.total, "sensor")}</b> within {radius} km of{" "}
        {data.place}
        {data.total > data.sensors.length && (
          <span className="text-muted">, showing the nearest {data.sensors.length}</span>
        )}
      </p>
      <fieldset disabled={busy || add.isPending}>
        <legend className="sr-only">Sensors to add</legend>
        <ul className="max-h-96 divide-y overflow-y-auto rounded-sm border">
          {data.sensors.map((s) => (
            <li key={s.location_id}>
              <label className="hover:bg-surface-2 flex cursor-pointer items-center gap-3 px-4 py-2.5">
                <input
                  type="checkbox"
                  className="accent-link size-4 shrink-0"
                  checked={s.linked || chosen.has(s.location_id)}
                  disabled={s.linked || (chosen.size >= MOST && !chosen.has(s.location_id))}
                  onChange={() => toggle(s.location_id)}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{s.name}</span>
                  <span className="text-muted flex flex-wrap gap-x-3 text-xs">
                    <span>
                      {number(s.distance_km)} km away, {ago(s.measured_at)}
                    </span>
                    {s.is_reference && (
                      <Badge tone="success" icon="check">
                        Official monitor
                      </Badge>
                    )}
                    {s.linked && <Badge icon="check">Added</Badge>}
                  </span>
                </span>
                <span className="whitespace-nowrap">
                  <span className="num">{number(s.pm25)}</span>{" "}
                  <span className="text-muted text-xs">µg/m³</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        {free.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
            <Button variant="ghost" onClick={() => setChosen(new Set(nearest))}>
              {free.length > MOST ? `Choose the nearest ${MOST}` : "Choose all"}
            </Button>
            <Button type="submit" variant="primary" icon="plus" disabled={!chosen.size}>
              Add {chosen.size ? plural(chosen.size, "sensor") : "sensors"}
            </Button>
          </div>
        )}
      </fieldset>
      {add.error && <Failure error={add.error} />}
      {jobId && (
        <div className="grid gap-3 border-t pt-4">
          <Stepper stages={["Download readings", "Update charts"]} job={job} error={error} />
          {job?.status === "succeeded" && (
            <div className="flex gap-2">
              <ButtonLink href={href("/overview")} variant="primary" icon="overview">
                See the air now
              </ButtonLink>
              <ButtonLink href={href("/sensors")}>See the sensors</ButtonLink>
            </div>
          )}
        </div>
      )}
    </form>
  );
}
