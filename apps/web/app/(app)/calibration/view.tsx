"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { BeforeAfter } from "@/components/charts/before-after";
import { CalibrationCard } from "@/components/sensor/calibration-card";
import { useStandard } from "@/components/ui/air";
import {
  Button,
  ButtonLink,
  Empty,
  Failure,
  Field,
  Input,
  Loaded,
  PageHeader,
  Panel,
  Select,
  Skeleton,
} from "@/components/ui/primitives";
import { Stepper } from "@/components/ui/stepper";
import { api, unwrap } from "@/lib/api/client";
import { POLLUTANTS } from "@/lib/format";
import { useDataJob } from "@/lib/jobs";
import { q, type Sensor } from "@/lib/queries";
import { useScope } from "@/lib/scope";
import { useCanEdit } from "@/lib/session";
import { CloudSkeleton, ErrorCloud } from "./cloud";

const STAGES = ["Prepare", "Train", "Validate", "Conformalize", "Score", "Check drift"];

export function CalibrationPage() {
  const { indexCode } = useStandard();
  const { href } = useScope();
  const sensors = useQuery(q.sensors(indexCode));
  return (
    <div className="grid gap-5">
      <PageHeader
        title="Calibration"
        lead="Correct a low-cost sensor against a reference at the same site. Three models compete, the best one is kept, and it is tested on later hours it has never seen."
      />
      <Loaded
        query={sensors}
        skeleton={
          <>
            <CloudSkeleton />
            <Skeleton className="h-96" />
          </>
        }
      >
        {(list) => {
          const targets = list.filter((s) => !s.is_reference && s.status !== "retired");
          const pollutants = new Set(list.filter((s) => s.is_reference).map((s) => s.pollutant));
          const possible = targets.filter((s) => pollutants.has(s.pollutant));
          if (possible.length) return <Studio sensors={possible} all={list} />;
          return (
            <Panel>
              <Empty
                title="Nothing to calibrate yet"
                action={
                  <ButtonLink href={href("/network")} variant="primary" icon="plus">
                    Add sensors
                  </ButtonLink>
                }
              >
                You need a low-cost sensor and a reference instrument that measure the same
                pollutant, with at least 28 days in common. In some cities the official monitors are
                on the live map too.
              </Empty>
            </Panel>
          );
        }}
      </Loaded>
    </div>
  );
}

function Studio({ sensors, all }: { sensors: Sensor[]; all: Sensor[] }) {
  const { params, set } = useScope();
  const canEdit = useCanEdit();
  const wanted = params.get("sensor");
  // Start with a sensor that stands beside a reference, because only that gives a fair result.
  const beside = (s: Sensor) =>
    all.some((r) => r.is_reference && r.site_id === s.site_id && r.pollutant === s.pollutant);
  const sensor = sensors.find((s) => s.id === wanted) ?? sensors.find(beside) ?? sensors[0]!;
  const references = all
    .filter((s) => s.is_reference && s.pollutant === sensor.pollutant)
    .sort((a, b) => Number(b.site_id === sensor.site_id) - Number(a.site_id === sensor.site_id));
  const [chosen, setChosen] = useState<string | null>(null);
  const reference = references.find((r) => r.id === chosen) ?? references[0];
  const calibrations = useQuery(q.calibrations(sensor.id));
  const { job, error, jobId, setJobId, busy } = useDataJob();
  const active = calibrations.data?.find((c) => c.status === "active");

  const start = useMutation({
    mutationFn: (form: FormData) => {
      const at = (name: string, end = "") => {
        const value = String(form.get(name) ?? "");
        return value ? `${value}T${end || "00:00:00"}Z` : null;
      };
      return unwrap(
        api.POST("/v1/sensors/{sensor_id}/calibrations", {
          params: { path: { sensor_id: sensor.id } },
          body: {
            reference_sensor_id: reference?.id ?? "",
            trained_from: at("from"),
            trained_to: at("to", "23:59:59"),
            confidence: Number(form.get("confidence")),
          },
        }),
      );
    },
    onSuccess: ({ job_id }) => setJobId(job_id),
  });

  return (
    <>
      {active
        ? active.model_card.scatter.length > 1 && (
            <ErrorCloud key={active.id} calibration={active} />
          )
        : calibrations.isPending && sensor.calibration_id && <CloudSkeleton />}
      <div className="grid items-start gap-5 lg:grid-cols-12">
        <Panel title="Set up" className="lg:col-span-4">
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              start.mutate(new FormData(event.currentTarget));
            }}
          >
            <Field label="Sensor">
              <Select
                value={sensor.id}
                disabled={busy}
                onChange={(event) => {
                  set({ sensor: event.target.value });
                  setChosen(null);
                  setJobId(null);
                  start.reset();
                }}
              >
                {sensors.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({POLLUTANTS[s.pollutant]})
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Reference"
              hint={
                reference && reference.site_id !== sensor.site_id
                  ? "This reference is at another site. The result is only fair if both breathe the same air."
                  : undefined
              }
            >
              <Select
                value={reference?.id}
                disabled={busy}
                onChange={(event) => setChosen(event.target.value)}
              >
                {references.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {r.site_id === sensor.site_id ? "" : ` (${r.site_name})`}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(8.25rem,1fr))] gap-3">
              <Field label="From" hint="Optional">
                <Input type="date" name="from" disabled={busy} />
              </Field>
              <Field label="To" hint="Optional">
                <Input type="date" name="to" disabled={busy} />
              </Field>
            </div>
            <Field label="Range should hold the true value" hint="A higher aim gives wider ranges.">
              <Select name="confidence" defaultValue="0.9" disabled={busy}>
                <option value="0.8">80% of the time</option>
                <option value="0.9">90% of the time</option>
                <option value="0.95">95% of the time</option>
              </Select>
            </Field>
            {start.error && <Failure error={start.error} />}
            <Button
              type="submit"
              variant="primary"
              icon="calibration"
              disabled={busy || start.isPending || !canEdit || !reference}
            >
              {active ? "Recalibrate" : "Calibrate"}
            </Button>
            {!canEdit && <p className="text-muted text-xs">Ask an editor to run calibrations.</p>}
          </form>
        </Panel>

        <div className="grid gap-5 lg:col-span-8">
          {jobId && (
            <Panel title="Progress">
              <Stepper stages={STAGES} job={job} error={error} />
            </Panel>
          )}
          <Panel title="Before and after">
            <Loaded query={calibrations} skeleton={<Skeleton className="h-[440px]" />}>
              {() =>
                active ? (
                  <BeforeAfter key={active.id} calibration={active} />
                ) : (
                  <Empty title={`${sensor.name} isn’t calibrated yet`}>
                    Its accuracy against the reference appears here once a calibration finishes. It
                    usually takes under a minute.
                  </Empty>
                )
              }
            </Loaded>
          </Panel>
          {active && (
            <Panel title="Model card">
              <CalibrationCard calibration={active} />
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}
