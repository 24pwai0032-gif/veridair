"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { Age } from "@/components/ui/age";
import { CategoryNow, Reading, SensorState, useStandard } from "@/components/ui/air";
import {
  Button,
  ButtonLink,
  Dialog,
  Empty,
  Field,
  IconButton,
  Input,
  Loaded,
  PageHeader,
  Panel,
  Select,
  Skeleton,
} from "@/components/ui/primitives";
import { toastError } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { plural, POLLUTANTS } from "@/lib/format";
import { q, type Sensor } from "@/lib/queries";
import { useScope } from "@/lib/scope";
import { useCanEdit } from "@/lib/session";

const STATES = {
  all: { label: "All states", test: () => true },
  drifting: { label: "Drifting", test: (s: Sensor) => s.drifting },
  offline: { label: "Offline", test: (s: Sensor) => !s.online && s.status === "active" },
  uncalibrated: {
    label: "Not calibrated",
    test: (s: Sensor) => !s.is_reference && !s.calibration_id,
  },
  reference: { label: "Reference", test: (s: Sensor) => s.is_reference },
};
type State = keyof typeof STATES;

export function Sensors() {
  const { indexCode } = useStandard();
  const { href } = useScope();
  const sensors = useQuery(q.sensors(indexCode));
  return (
    <div className="grid gap-5">
      <PageHeader title="Sensors" />
      <Panel flush>
        <Loaded query={sensors} skeleton={<Skeleton className="m-4 h-96" />}>
          {(list) =>
            list.length ? (
              <List sensors={list} />
            ) : (
              <div className="px-4">
                <Empty
                  title="No sensors yet"
                  action={
                    <ButtonLink href={href("/network")} variant="primary" icon="plus">
                      Add sensors
                    </ButtonLink>
                  }
                >
                  Follow live public sensors, or upload a CSV and sensors are created from the names
                  in it.
                </Empty>
              </div>
            )
          }
        </Loaded>
      </Panel>
    </div>
  );
}

const GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 md:grid-cols-[1.5fr_0.5fr_1.3fr_1.7fr_0.9fr_0.7fr_4.5rem]";

function List({ sensors }: { sensors: Sensor[] }) {
  const [text, setText] = useState("");
  const [state, setState] = useState<State>("all");
  const { href } = useScope();
  const { indexCode } = useStandard();
  const canEdit = useCanEdit();
  const client = useQueryClient();
  const scroller = useRef<HTMLDivElement>(null);
  const found = useMemo(() => {
    const wanted = text.toLowerCase().trim();
    const haystack = (s: Sensor) =>
      `${s.name} ${s.site_name} ${s.vendor ?? ""} ${POLLUTANTS[s.pollutant]}`.toLowerCase();
    return sensors.filter((s) => STATES[state].test(s) && haystack(s).includes(wanted));
  }, [sensors, state, text]);
  // eslint-disable-next-line react-hooks/incompatible-library -- it re-renders this list itself
  const rows = useVirtualizer({
    count: found.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 61,
    overscan: 8,
    getItemKey: (i) => found[i]?.id ?? i,
  });

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        <Input
          aria-label="Find a sensor"
          type="search"
          placeholder="Find by name, site or maker"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="sm:w-72"
        />
        <Select
          aria-label="State"
          value={state}
          onChange={(e) => setState(e.target.value as State)}
          className="sm:w-44!"
        >
          {Object.entries(STATES).map(([key, { label }]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </Select>
        <span className="text-muted ml-auto text-xs" role="status">
          {plural(found.length, "sensor")}
        </span>
      </div>
      <div className="hidden border-b md:block" aria-hidden>
        <div className={`${GRID} text-muted py-2 text-xs`}>
          <span>Sensor</span>
          <span>Measures</span>
          <span>Latest</span>
          <span>Category</span>
          <span>State</span>
          <span>Updated</span>
        </div>
      </div>
      <div ref={scroller} className="max-h-[68vh] overflow-y-auto">
        <ul className="relative" style={{ height: rows.getTotalSize() }}>
          {rows.getVirtualItems().map((row) => {
            const s = found[row.index];
            if (!s) return null;
            return (
              <li
                key={row.key}
                ref={rows.measureElement}
                data-index={row.index}
                style={{ transform: `translateY(${row.start}px)` }}
                className={`${GRID} hover:bg-surface-2 absolute inset-x-0 top-0 border-b py-2.5`}
                onMouseEnter={() => void client.prefetchQuery(q.sensor(s.id, indexCode))}
              >
                <span className="min-w-0">
                  <Link
                    href={href(`/sensors/${s.id}`)}
                    className="line-clamp-2 font-medium hover:underline"
                  >
                    {s.name}
                  </Link>
                  <span className="text-muted block truncate text-xs">{s.site_name}</span>
                </span>
                <span className="hidden md:block">{POLLUTANTS[s.pollutant]}</span>
                <span className="text-right md:text-left">
                  <Reading sensor={s} />
                </span>
                <span className="hidden md:block">
                  <CategoryNow sensor={s} />
                </span>
                <SensorState sensor={s} />
                <span className="text-muted hidden text-xs md:block">
                  {s.latest ? <Age at={s.latest.ts} /> : "–"}
                </span>
                {canEdit && <Actions sensor={s} />}
              </li>
            );
          })}
        </ul>
        {!found.length && <p className="text-muted p-4">No sensor matches these filters.</p>}
      </div>
    </>
  );
}

function Actions({ sensor }: { sensor: Sensor }) {
  const client = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const save = useMutation({
    mutationFn: (body: { name?: string; status?: Sensor["status"] }) =>
      unwrap(
        api.PATCH("/v1/sensors/{sensor_id}", {
          params: { path: { sensor_id: sensor.id } },
          body,
        }),
      ),
    onMutate: async (body) => {
      await client.cancelQueries({ queryKey: ["sensors"] });
      const before = client.getQueriesData<Sensor[]>({ queryKey: ["sensors"] });
      client.setQueriesData<Sensor[]>({ queryKey: ["sensors"] }, (list) =>
        list?.map((s) => (s.id === sensor.id ? { ...s, ...body } : s)),
      );
      return { before };
    },
    onError: (error, _body, context) => {
      context?.before.forEach(([key, value]) => client.setQueryData(key, value));
      toastError(error);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ["sensors"] });
      void client.invalidateQueries({ queryKey: ["sensor", sensor.id] });
    },
  });
  const paused = sensor.status === "paused";
  return (
    <span className="flex justify-end">
      <IconButton icon="edit" label={`Rename ${sensor.name}`} onClick={() => setRenaming(true)} />
      <IconButton
        icon={paused ? "play" : "pause"}
        label={`${paused ? "Resume" : "Pause"} ${sensor.name}`}
        onClick={() => save.mutate({ status: paused ? "active" : "paused" })}
      />
      <Dialog open={renaming} onClose={() => setRenaming(false)} title="Rename sensor">
        <form
          className="grid gap-4 p-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate({ name: String(new FormData(event.currentTarget).get("name")) });
            setRenaming(false);
          }}
        >
          <Field
            label="Name"
            hint="Uploads match sensors by name, so use the new name in later files."
          >
            <Input name="name" defaultValue={sensor.name} required maxLength={120} autoFocus />
          </Field>
          <Button type="submit" variant="primary" className="justify-self-end">
            Save name
          </Button>
        </form>
      </Dialog>
    </span>
  );
}
