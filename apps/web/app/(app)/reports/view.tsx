"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
  Button,
  ConfirmDelete,
  Dialog,
  Empty,
  Failure,
  Field,
  IconButton,
  Loaded,
  PageHeader,
  Panel,
  Select,
  Skeleton,
} from "@/components/ui/primitives";
import { Stepper } from "@/components/ui/stepper";
import { toastError } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { dateTime } from "@/lib/format";
import { useJob } from "@/lib/jobs";
import { q, type Report } from "@/lib/queries";
import { LANGUAGES, months, periodName, type Language } from "@/lib/reports";
import { useCanEdit, useSession } from "@/lib/session";
import { Booklet } from "./booklet";

const getFile = (id: string) =>
  unwrap(
    api.GET("/v1/reports/{report_id}/download", {
      params: { path: { report_id: id } },
      parseAs: "blob",
    }),
  ) as Promise<Blob>;

export function ReportsPage() {
  const reports = useQuery(q.reports());
  const canEdit = useCanEdit();
  const { me } = useSession();
  const [reading, setReading] = useState<Report | null>(null);
  return (
    <div className="grid gap-5">
      <PageHeader
        title="Reports"
        lead="A PDF with the days over the limit, drift, calibration and missing data. Last month’s is made on the 1st."
      />
      <div className="grid items-start gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
        {me.isPending ? (
          <Skeleton className="h-[514px]" />
        ) : (
          canEdit && <NewReport onReady={setReading} />
        )}
        <section>
          <h2 className="halo text-base font-medium">Finished reports</h2>
          <Loaded query={reports} skeleton={<Skeleton className="mt-6 h-64" />}>
            {(rows) =>
              rows.length ? (
                <Shelf rows={rows} canEdit={canEdit} onRead={setReading} />
              ) : (
                <Panel className="mt-3">
                  <Empty title="No reports yet">
                    {canEdit
                      ? "Choose a month and a language to make the first one."
                      : "Someone who can edit this network can make one."}
                  </Empty>
                </Panel>
              )
            }
          </Loaded>
        </section>
      </div>
      <Reader report={reading} onClose={() => setReading(null)} />
    </div>
  );
}

function NewReport({ onReady }: { onReady: (report: Report) => void }) {
  const client = useQueryClient();
  const { workspace } = useSession();
  const options = useMemo(() => months(), []);
  const [month, setMonth] = useState(1);
  const [language, setLanguage] = useState<Language>("en");
  const [jobId, setJobId] = useState<string | null>(null);
  const { job, error } = useJob(jobId, (ended) => {
    const id = ended.result?.report_id;
    if (ended.status !== "succeeded") return;
    void client
      .fetchQuery({ ...q.reports(), staleTime: 0 })
      .then((all) => all.find((r) => r.id === id))
      .then((made) => made && onReady(made));
  });
  const make = useMutation({
    mutationFn: () => {
      const { start, end } = options[month]!;
      return unwrap(
        api.POST("/v1/reports", { body: { period_start: start, period_end: end, language } }),
      );
    },
    onSuccess: ({ job_id }) => setJobId(job_id),
    onError: toastError,
  });
  const working =
    make.isPending ||
    (jobId !== null && !error && !["succeeded", "failed"].includes(job?.status ?? ""));
  return (
    <Panel title="New report">
      <Booklet
        start={options[month]!.start}
        language={language}
        network={workspace?.name ?? ""}
        done={jobId === null || error ? 0 : job?.status === "succeeded" ? 1 : (job?.progress ?? 0)}
        className="mx-auto mt-2 mb-8 w-36"
      />
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          make.mutate();
        }}
      >
        <Field label="Month">
          <Select value={month} onChange={(event) => setMonth(Number(event.target.value))}>
            {options.map((m, i) => (
              <option key={m.start} value={i}>
                {m.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Language"
          hint={language === "en" ? undefined : "This translation hasn’t been officially checked."}
        >
          <Select
            value={language}
            onChange={(event) => setLanguage(event.target.value as Language)}
          >
            {Object.entries(LANGUAGES).map(([code, name]) => (
              <option key={code} value={code} lang={code}>
                {name}
              </option>
            ))}
          </Select>
        </Field>
        <Button type="submit" variant="primary" disabled={working}>
          Make report
        </Button>
        {jobId && <Stepper stages={["Write", "Ready"]} job={job} error={error} />}
      </form>
    </Panel>
  );
}

/** The finished reports as books on a glass ledge. */
function Shelf({
  rows,
  canEdit,
  onRead,
}: {
  rows: Report[];
  canEdit: boolean;
  onRead: (report: Report) => void;
}) {
  const client = useQueryClient();
  const { workspace } = useSession();
  const remove = useMutation({
    mutationFn: (id: string) =>
      unwrap(api.DELETE("/v1/reports/{report_id}", { params: { path: { report_id: id } } })),
    onSuccess: () => client.invalidateQueries({ queryKey: ["reports"] }),
    onError: toastError,
  });
  const [doomed, setDoomed] = useState<Report | null>(null);
  return (
    <>
      <ul className="mt-6 grid grid-cols-[repeat(auto-fill,minmax(min(230px,100%),1fr))] gap-y-10 overflow-x-clip">
        {rows.map((r) => (
          <li key={r.id} className="group relative">
            <Booklet
              start={r.period_start}
              language={r.language}
              network={workspace?.name ?? ""}
              className="mx-auto w-40"
            />
            <div className="ledge" />
            <div className="flex items-start justify-center gap-1 px-3 pt-3">
              <div className="min-w-0">
                <button
                  type="button"
                  onClick={() => onRead(r)}
                  className="halo text-left font-medium after:absolute after:inset-0"
                >
                  {periodName(r.period_start, r.period_end)}
                </button>
                <p className="halo text-xs">
                  <span lang={r.language}>{LANGUAGES[r.language]}</span>, made{" "}
                  {dateTime(r.created_at)}
                </p>
              </div>
              {canEdit && (
                <IconButton
                  icon="close"
                  label={`Delete the report for ${periodName(r.period_start, r.period_end)}`}
                  className="relative z-1"
                  onClick={() => setDoomed(r)}
                />
              )}
            </div>
          </li>
        ))}
      </ul>
      <ConfirmDelete
        title={doomed && "Delete this report?"}
        onClose={() => setDoomed(null)}
        onDelete={() => doomed && remove.mutate(doomed.id)}
      >
        The PDF is removed for everyone. You can make it again from the same data.
      </ConfirmDelete>
    </>
  );
}

/** The browser's own PDF viewer. Phones often lack one inside a page, so they get the download. */
function Reader({ report, onClose }: { report: Report | null; onClose: () => void }) {
  const file = useQuery({
    queryKey: ["report-file", report?.id],
    queryFn: () => getFile(report!.id),
    enabled: report !== null,
    staleTime: Infinity,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file.data || !report) return;
    const made = URL.createObjectURL(file.data);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the link must be released again
    setUrl(made);
    return () => {
      URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [file.data, report]);
  const name = report ? periodName(report.period_start, report.period_end) : "";
  return (
    <Dialog open={report !== null} onClose={onClose} title={name} className="w-[min(96vw,900px)]!">
      <div className="grid gap-3 p-3">
        {file.error ? (
          <Failure error={file.error} retry={() => void file.refetch()} />
        ) : url ? (
          <>
            <iframe
              src={url}
              title={`Report for ${name}`}
              className="hidden h-[74vh] w-full rounded-sm border bg-white md:block"
            />
            <a
              href={url}
              download={`veridair-${report?.period_start}-${report?.language}.pdf`}
              className="bg-primary text-on-primary hover:bg-primary-hover inline-flex h-9 items-center justify-center rounded-sm px-3 text-sm font-medium"
            >
              Download the PDF
            </a>
          </>
        ) : (
          <Skeleton className="h-9 md:h-[74vh]" />
        )}
      </div>
    </Dialog>
  );
}
