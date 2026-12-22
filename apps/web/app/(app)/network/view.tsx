"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, type DragEvent } from "react";
import { useSites, useStandard } from "@/components/ui/air";
import {
  Badge,
  Button,
  ButtonLink,
  cx,
  Dialog,
  Empty,
  Failure,
  Field,
  IconButton,
  Input,
  Loaded,
  PageHeader,
  Panel,
  Skeleton,
} from "@/components/ui/primitives";
import { Icon } from "@/components/ui/icons";
import { Stepper } from "@/components/ui/stepper";
import { toast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { plural } from "@/lib/format";
import { useJob } from "@/lib/jobs";
import { DATA_KEYS, q, type Sensor, type Site } from "@/lib/queries";
import { useScope } from "@/lib/scope";
import { useCanEdit } from "@/lib/session";

const NetworkMap = dynamic(() => import("@/components/map/network-map"), {
  ssr: false,
  loading: () => <Skeleton className="size-full" />,
});

const MAX_MB = 50;
const EXAMPLE = `timestamp,sensor,value,pollutant,unit,site,lat,lon,reference,temp_c,rh_pct
2026-01-31T14:00:00Z,Roof PM-01,41.2,pm25,ug/m3,City hall,34.01,71.54,false,18.4,61
2026-01-31T14:00:00Z,Roof reference,30.5,pm25,ug/m3,City hall,34.01,71.54,true,18.4,61
`;

export function NetworkPage() {
  const canEdit = useCanEdit();
  return (
    <div className="grid gap-5">
      <PageHeader title="Network" lead="Where your sensors are, and how their readings arrive." />
      <Sites />
      {canEdit && (
        <div className="grid items-start gap-5 lg:grid-cols-2">
          <Upload />
          <OpenAQ />
        </div>
      )}
    </div>
  );
}

const NONE: Sensor[] = [];

function SiteMap({ sensors }: { sensors: Sensor[] }) {
  const sites = useSites(sensors);
  const { categories } = useStandard();
  const { href } = useScope();
  const router = useRouter();
  const points = useMemo(
    () =>
      sites
        .filter(({ site }) => site.lat !== 0 || site.lon !== 0)
        .map(({ site, worst, drifting }) => {
          const category = worst?.category ? categories.get(worst.category) : undefined;
          return {
            id: worst?.id ?? "",
            name: site.name,
            lat: site.lat,
            lon: site.lon,
            color: category?.color ?? null,
            label: `${category?.label ?? "no current category"}${drifting ? ", a sensor is drifting" : ""}`,
            alert: drifting,
          };
        }),
    [sites, categories],
  );
  return (
    <NetworkMap points={points} onSelect={(id) => id && router.push(href(`/sensors/${id}`))} />
  );
}

/** Refreshes every page's data when a job that adds readings succeeds. */
function useDataJob() {
  const client = useQueryClient();
  const [jobId, setJobId] = useState<string | null>(null);
  const state = useJob(jobId, (job) => {
    if (job.status === "succeeded")
      for (const key of DATA_KEYS) void client.invalidateQueries({ queryKey: [key] });
  });
  const busy =
    Boolean(jobId) && !state.error && !["succeeded", "failed"].includes(state.job?.status ?? "");
  return { ...state, jobId, setJobId, busy };
}

function Upload() {
  const { job, error, jobId, setJobId, busy } = useDataJob();
  const { href } = useScope();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<Error | null>(null);

  const send = useMutation({
    mutationFn: (sentinel: string) => {
      const body = new FormData();
      if (file) body.set("file", file);
      if (sentinel) body.set("sentinel", sentinel);
      return unwrap(
        api.POST("/v1/datasets", { body: body as never, bodySerializer: (b) => b as never }),
      );
    },
    onSuccess: ({ job_id }) => setJobId(job_id),
  });

  function choose(next: File | undefined) {
    setJobId(null);
    send.reset();
    const wrong = !next
      ? null
      : !next.name.toLowerCase().endsWith(".csv")
        ? "Choose a .csv file"
        : next.size > MAX_MB * 1024 * 1024
          ? `This file is over ${MAX_MB} MB. Split it and upload the parts.`
          : null;
    setProblem(wrong ? new Error(wrong) : null);
    setFile(wrong || !next ? null : next);
  }
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    if (!busy) choose(event.dataTransfer.files[0]);
  };

  return (
    <Panel
      title="Upload a CSV"
      action={
        <a
          href={`data:text/csv;charset=utf-8,${encodeURIComponent(EXAMPLE)}`}
          download="veridair-example.csv"
          className="text-link text-xs hover:underline"
        >
          Download an example
        </a>
      }
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          send.mutate(String(new FormData(event.currentTarget).get("sentinel")));
        }}
      >
        <button
          type="button"
          disabled={busy}
          onClick={() => input.current?.click()}
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={drop}
          className={cx(
            "grid min-h-28 place-content-center justify-items-center gap-1.5 rounded-md border border-dashed px-4 text-center transition-colors",
            over ? "border-link bg-surface-2" : "hover:bg-surface-2",
          )}
        >
          <Icon name="upload" className="text-muted" />
          {file ? (
            <span className="font-medium break-all">{file.name}</span>
          ) : (
            <span>Choose a CSV or drop it here</span>
          )}
          <span className="text-muted text-xs">
            One row per reading: timestamp, sensor, value. New sensors also need a pollutant.
          </span>
        </button>
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          aria-label="CSV file"
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            choose(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <div className="flex items-end gap-3">
          <div className="w-44">
            <Field label="Value that means missing">
              <Input name="sentinel" inputMode="decimal" placeholder="For example -200" />
            </Field>
          </div>
          <Button
            type="submit"
            variant="primary"
            icon="upload"
            className="ml-auto"
            disabled={!file || busy || send.isPending}
          >
            {send.isPending ? "Uploading" : "Upload"}
          </Button>
        </div>
        {(problem ?? send.error) && <Failure error={(problem ?? send.error)!} />}
      </form>
      {jobId && (
        <div className="mt-5 grid gap-3 border-t pt-4">
          <Stepper
            stages={["Read file", "Save readings", "Update charts"]}
            job={job}
            error={error}
          />
          {job?.status === "succeeded" && (
            <div className="flex gap-2">
              <ButtonLink href={href("/calibration")} variant="primary" icon="calibration">
                Calibrate a sensor
              </ButtonLink>
              <ButtonLink href={href("/sensors")}>See the sensors</ButtonLink>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

function OpenAQ() {
  const { job, error, jobId, setJobId, busy } = useDataJob();
  const link = useMutation({
    mutationFn: (form: FormData) => {
      const ids = String(form.get("ids"))
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(Number);
      return unwrap(
        api.POST("/v1/connectors/openaq", {
          body: { location_ids: ids, days: Number(form.get("days")) },
        }),
      );
    },
    onSuccess: ({ job_id }) => setJobId(job_id),
  });
  return (
    <Panel title="Link OpenAQ stations">
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          link.mutate(new FormData(event.currentTarget));
        }}
      >
        <Field
          label="Location numbers"
          hint={
            <>
              Find a station on{" "}
              <a
                href="https://explore.openaq.org"
                target="_blank"
                rel="noreferrer"
                className="text-link underline"
              >
                explore.openaq.org
              </a>
              . Its number is at the end of the page address.
            </>
          }
        >
          <Input
            name="ids"
            required
            pattern="\s*\d+([\s,]+\d+)*\s*"
            title="Numbers separated by commas"
            placeholder="8118, 2178"
          />
        </Field>
        <div className="flex items-end gap-3">
          <div className="w-44">
            <Field label="Days of history">
              <Input name="days" type="number" min={1} max={365} defaultValue={90} required />
            </Field>
          </div>
          <Button type="submit" className="ml-auto" disabled={busy || link.isPending}>
            Link stations
          </Button>
        </div>
        {link.error && <Failure error={link.error} />}
      </form>
      {jobId && (
        <div className="mt-5 border-t pt-4">
          <Stepper stages={["Download from OpenAQ", "Update charts"]} job={job} error={error} />
        </div>
      )}
      <p className="text-muted mt-4 text-xs">
        New readings arrive every hour. Each provider’s licence and credit stay with its data.
      </p>
    </Panel>
  );
}

function Sites() {
  const sites = useQuery(q.sites());
  const { indexCode } = useStandard();
  const sensors = useQuery(q.sensors(indexCode));
  const { href } = useScope();
  const canEdit = useCanEdit();
  const [editing, setEditing] = useState<Site | null>(null);
  return (
    <Panel title="Sites" flush>
      <Loaded query={sites} skeleton={<Skeleton className="m-4 h-48" />}>
        {(list) =>
          list.length ? (
            <div className="grid lg:grid-cols-[minmax(0,1fr)_380px]">
              <div className="h-72 overflow-hidden lg:h-auto lg:min-h-[420px] lg:rounded-bl-md">
                <SiteMap sensors={sensors.data ?? NONE} />
              </div>
              <ul className="divide-y lg:border-l">
                {list.map((site) => {
                  const here = sensors.data?.filter((s) => s.site_id === site.id) ?? [];
                  return (
                    <li key={site.id} className="flex items-start justify-between gap-3 px-4 py-3">
                      <div className="min-w-0">
                        <p className="font-medium">{site.name}</p>
                        <p className="text-muted text-xs">
                          <span className="num">
                            {site.lat.toFixed(4)}, {site.lon.toFixed(4)}
                          </span>{" "}
                          · {site.timezone}
                          {site.license && ` · ${site.license}`}
                          {site.attribution && ` · ${site.attribution}`}
                        </p>
                        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                          {here.map((s) => (
                            <Link
                              key={s.id}
                              href={href(`/sensors/${s.id}`)}
                              className="text-link hover:underline"
                            >
                              {s.name}
                            </Link>
                          ))}
                          {!here.length && sensors.data && (
                            <span className="text-muted">{plural(0, "sensor")}</span>
                          )}
                        </p>
                        {site.lat === 0 && site.lon === 0 && (
                          <Badge tone="warning" icon="alert">
                            No position yet
                          </Badge>
                        )}
                      </div>
                      {canEdit && (
                        <IconButton
                          icon="edit"
                          label={`Edit ${site.name}`}
                          onClick={() => setEditing(site)}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <div className="px-4">
              <Empty title="No sites yet">
                Sites are created from the “site” column of your CSV, or from the OpenAQ stations
                you link.
              </Empty>
            </div>
          )
        }
      </Loaded>
      <Dialog open={Boolean(editing)} onClose={() => setEditing(null)} title="Edit site">
        {editing && <EditSite site={editing} onDone={() => setEditing(null)} />}
      </Dialog>
    </Panel>
  );
}

function EditSite({ site, onDone }: { site: Site; onDone: () => void }) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (form: FormData) =>
      unwrap(
        api.PATCH("/v1/sites/{site_id}", {
          params: { path: { site_id: site.id } },
          body: {
            name: String(form.get("name")),
            lat: Number(form.get("lat")),
            lon: Number(form.get("lon")),
            timezone: String(form.get("timezone")),
          },
        }),
      ),
    onSuccess: () => {
      for (const key of ["sites", "sensors", "sensor", "compliance", "days"])
        void client.invalidateQueries({ queryKey: [key] });
      toast("Site saved");
      onDone();
    },
  });
  return (
    <form
      className="grid gap-4 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(new FormData(event.currentTarget));
      }}
    >
      <Field label="Name">
        <Input name="name" defaultValue={site.name} required maxLength={120} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Latitude">
          <Input
            name="lat"
            type="number"
            step="any"
            min={-90}
            max={90}
            defaultValue={site.lat}
            required
          />
        </Field>
        <Field label="Longitude">
          <Input
            name="lon"
            type="number"
            step="any"
            min={-180}
            max={180}
            defaultValue={site.lon}
            required
          />
        </Field>
      </div>
      <Field label="Time zone" hint="Days over the limit are counted in local time.">
        <Input name="timezone" list="timezones" defaultValue={site.timezone} required />
      </Field>
      <datalist id="timezones">
        {Intl.supportedValuesOf("timeZone").map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
      {save.error && <Failure error={save.error} />}
      <Button
        type="submit"
        variant="primary"
        className="justify-self-end"
        disabled={save.isPending}
      >
        Save site
      </Button>
    </form>
  );
}
