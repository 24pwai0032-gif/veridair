"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { axis, Chart, Legend, tooltip, type Palette } from "@/components/charts/chart";
import { useStandard } from "@/components/ui/air";
import {
  Button,
  cx,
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
import { useFlat } from "@/components/world/scene";
import { api, unwrap } from "@/lib/api/client";
import { day, percent, POLLUTANTS, score } from "@/lib/format";
import { useJob } from "@/lib/jobs";
import { q, type ClassifierRun, type Sensor } from "@/lib/queries";
import { useCanEdit, useSession } from "@/lib/session";
import { Towers } from "./towers";

type Report = ClassifierRun["result"]["reports"][string];
const MODELS = ["K-NN", "LightGBM"];
const title = (code: string) => code.charAt(0).toUpperCase() + code.slice(1);
/** The room of the form, so that the results stay where they are when it arrives. */
const FORM = <Skeleton className="h-112 md:h-91 lg:h-79 xl:h-55" />;

export function ClassifierPage() {
  const runs = useQuery(q.classifierRuns());
  const { indexCode } = useStandard();
  const sensors = useQuery(q.sensors(indexCode));
  const { me } = useSession();
  const canEdit = useCanEdit();
  const flat = useFlat();
  const [chosen, setChosen] = useState<string | null>(null);
  const run = runs.data?.find((r) => r.id === chosen) ?? runs.data?.[0];
  const compared = useMemo(
    () =>
      MODELS.flatMap((name) => {
        const report = run?.result.reports[name];
        return report ? [{ name, report }] : [];
      }),
    [run],
  );
  return (
    <div className="grid gap-5">
      <PageHeader
        title="Classifier lab"
        lead="Predict low, medium or high pollution from low-cost signals alone. K-nearest neighbours, the course method, runs beside LightGBM on the same later test period."
      />
      {(runs.isPending || compared.length > 0) && (
        <div className="relative -mt-4 h-[320px] sm:h-[400px] lg:-mt-28 lg:h-[500px]">
          {compared.length > 0 && <Towers reports={compared} className="h-full" />}
          {!flat && (
            <p className="halo pointer-events-none absolute bottom-24 left-0 hidden max-w-56 text-sm lg:block">
              Each row of bars is what the air really was, each column what the model said. The blue
              bars are right answers, the orange ones mistakes.
            </p>
          )}
        </div>
      )}
      {me.isPending
        ? FORM
        : canEdit && (
            <Loaded query={sensors} skeleton={FORM}>
              {(list) => <Setup sensors={list} onDone={setChosen} />}
            </Loaded>
          )}
      <Loaded query={runs} skeleton={<Skeleton className="h-96" />}>
        {(list) => {
          if (!run)
            return (
              <Panel>
                <Empty title="No comparisons yet">
                  Choose what to predict and from which sensors, then run the comparison.
                </Empty>
              </Panel>
            );
          return (
            <>
              {list.length > 1 && (
                <Select
                  aria-label="Comparison"
                  value={run.id}
                  onChange={(event) => setChosen(event.target.value)}
                  className="w-full sm:w-96"
                >
                  {list.map((r) => (
                    <option key={r.id} value={r.id}>
                      {day(r.created_at)}:{" "}
                      {r.result.bands === "tertile" ? "equal thirds" : "EPA bands"}
                      {`, K-NN ${score(r.result.reports["K-NN"]?.macro_f1)}`}
                    </option>
                  ))}
                </Select>
              )}
              <Results key={run.id} run={run} />
            </>
          );
        }}
      </Loaded>
    </div>
  );
}

function Setup({ sensors, onDone }: { sensors: Sensor[]; onDone: (run: string) => void }) {
  const client = useQueryClient();
  const targets = sensors.filter((s) => s.is_reference && s.unit !== "raw");
  const [targetId, setTargetId] = useState(targets[0]?.id);
  const target = targets.find((s) => s.id === targetId) ?? targets[0];
  const inputs = sensors.filter((s) => !s.is_reference && s.site_id === target?.site_id);
  const [jobId, setJobId] = useState<string | null>(null);
  const [problem, setProblem] = useState<Error | null>(null);
  const { job, error } = useJob(jobId, (done) => {
    if (done.status !== "succeeded") return;
    void client.invalidateQueries({ queryKey: ["classifier"] });
    onDone(String(done.result?.run_id));
  });
  const busy = Boolean(jobId) && !error && !["succeeded", "failed"].includes(job?.status ?? "");
  const start = useMutation({
    mutationFn: (form: FormData) =>
      unwrap(
        api.POST("/v1/models/classifier/train", {
          body: {
            target_sensor_id: target?.id ?? "",
            feature_sensor_ids: form.getAll("input").map(String),
            bands: form.get("bands") === "standard" ? "standard" : "tertile",
            val_start: String(form.get("val")),
            test_start: String(form.get("test")),
          },
        }),
      ),
    onSuccess: ({ job_id }) => setJobId(job_id),
  });

  // A starting point: test on the newest 24 days and tune on the 24 before them.
  const newest = target?.latest ? Date.parse(target.latest.ts) : 0;
  const back = (days: number) => new Date(newest - days * 86_400_000).toISOString().slice(0, 10);

  if (!target || !inputs.length)
    return (
      <Panel title="New comparison">
        <Empty title="This needs a reference and low-cost sensors at one site">
          The reference gives the true category. The low-cost sensors are what the models learn
          from.
        </Empty>
      </Panel>
    );
  return (
    <Panel title="New comparison">
      <form
        key={target.id}
        className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-[1.3fr_1fr_1.2fr_1.5fr]"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const none = !form.getAll("input").length;
          setProblem(none ? new Error("Choose at least one sensor to learn from") : null);
          if (!none) start.mutate(form);
        }}
      >
        <Field label="Predict" hint="The reference instrument">
          <Select value={target.id} onChange={(event) => setTargetId(event.target.value)}>
            {targets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({POLLUTANTS[s.pollutant]})
              </option>
            ))}
          </Select>
        </Field>
        <fieldset className="grid gap-1.5">
          <legend className="mb-1.5 text-xs font-medium">Learn from</legend>
          {inputs.map((s) => (
            <label key={s.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                name="input"
                value={s.id}
                defaultChecked
                className="accent-link size-4"
              />
              <span className="truncate">{s.name}</span>
            </label>
          ))}
        </fieldset>
        <Field
          label="Categories"
          hint={target.pollutant === "no2" ? undefined : "EPA has hourly bands for NO₂ only."}
        >
          <Select name="bands" defaultValue="tertile">
            <option value="standard" disabled={target.pollutant !== "no2"}>
              EPA bands
            </option>
            <option value="tertile">Equal thirds of training hours</option>
          </Select>
        </Field>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(8.25rem,1fr))] gap-3">
          <Field label="Tune from">
            <Input type="date" name="val" required defaultValue={newest ? back(48) : undefined} />
          </Field>
          <Field label="Test from">
            <Input type="date" name="test" required defaultValue={newest ? back(24) : undefined} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-4 md:col-span-full">
          <Button type="submit" variant="primary" icon="lab" disabled={busy || start.isPending}>
            Run comparison
          </Button>
          {(problem ?? start.error) && <Failure error={(problem ?? start.error)!} />}
        </div>
      </form>
      {jobId && (
        <div className="mt-5 border-t pt-4">
          <Stepper stages={["Prepare", "Train"]} job={job} error={error} />
        </div>
      )}
    </Panel>
  );
}

function Results({ run }: { run: ClassifierRun }) {
  const { result } = run;
  const majority = result.reports["Always the most common class"];
  return (
    <>
      <div className="grid gap-5 md:grid-cols-2">
        {MODELS.map((name) => {
          const report = result.reports[name];
          return (
            report && (
              <Panel key={name} title={name}>
                <p>
                  <span className="num text-2xl font-medium">{score(report.macro_f1)}</span>{" "}
                  <span className="text-muted">
                    macro-F1 on {report.n.toLocaleString("en")} test hours
                  </span>
                </p>
                <p className="text-muted mt-1 text-xs">
                  {name === "K-NN"
                    ? `${result.knn_params.k} neighbours, weighted by ${result.knn_params.weights === "distance" ? "distance" : "count"}`
                    : `${result.lgbm_rounds} boosted trees`}
                  . Accuracy {percent(report.accuracy)}
                  {majority &&
                    `. Always guessing the commonest category scores ${score(majority.macro_f1)}`}
                </p>
                <Confusion report={report} name={name} />
              </Panel>
            )
          );
        })}
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel title="How many neighbours?">
          <Neighbours rows={result.tuning} best={Number(result.knn_params.k)} />
        </Panel>
        <Panel title="What changes the score" flush>
          <Scores reports={result.reports} />
        </Panel>
      </div>
      {result.monthly.length > 1 && (
        <Panel title="K-NN month by month">
          <Monthly rows={result.monthly} />
        </Panel>
      )}
    </>
  );
}

function Confusion({ report, name }: { report: Report; name: string }) {
  const labels = report.labels.map(title);
  const option = useMemo(
    () => (c: Palette) => {
      const names = report.labels.map(title);
      const totals = report.confusion.map((row) => row.reduce((a, b) => a + b, 0) || 1);
      const cells = report.confusion.flatMap((row, i) =>
        row.map((n, j) => [j, names.length - 1 - i, n / totals[i]!, n]),
      );
      const base = { type: "category", splitLine: { show: false }, nameLocation: "middle" };
      return {
        grid: { left: 78, right: 8, top: 8, bottom: 46 },
        xAxis: { ...axis(c), ...base, data: names, name: "Predicted", nameGap: 28 },
        yAxis: { ...axis(c), ...base, data: [...names].reverse(), name: "Actual", nameGap: 58 },
        visualMap: {
          show: false,
          min: 0,
          max: 1,
          dimension: 2,
          inRange: { color: [c.surface2, c.heat] },
        },
        tooltip: {
          ...tooltip(c),
          formatter: ({ value }: { value: [number, number, number, number] }) =>
            `Actual ${names[names.length - 1 - value[1]]}, predicted ${names[value[0]]}<br/><b>${value[3].toLocaleString("en")}</b> hours, ${percent(value[2])} of the row`,
        },
        series: [
          {
            type: "heatmap",
            data: cells,
            itemStyle: { borderColor: c.surface, borderWidth: 2, borderRadius: 4 },
            label: {
              show: true,
              color: c.text,
              fontSize: 13,
              formatter: ({ value }: { value: [number, number, number, number] }) =>
                `${percent(value[2])}\n${value[3].toLocaleString("en")} h`,
            },
          },
        ],
      };
    },
    [report],
  );
  return (
    <Chart
      option={option}
      label={`${name} confusion matrix`}
      className="h-64"
      legend={<p className="text-muted text-xs">Share of each actual category</p>}
      exportName={`${name} confusion matrix`}
      table={() => ({
        head: ["Actual", ...labels.map((l) => `Predicted ${l.toLowerCase()}`)],
        rows: report.confusion.map((row, i) => [labels[i] ?? "", ...row]),
      })}
    />
  );
}

function Neighbours({ rows, best }: { rows: ClassifierRun["result"]["tuning"]; best: number }) {
  const [curve, unscaled] = useMemo(
    () =>
      [true, false].map((scaled) => {
        const top = new Map<number, number>();
        for (const r of rows)
          if (r.scaled === scaled) top.set(r.k, Math.max(top.get(r.k) ?? 0, r.macro_f1));
        return [...top].sort((a, b) => a[0] - b[0]);
      }) as [[number, number][], [number, number][]],
    [rows],
  );
  const option = useMemo(
    () => (c: Palette) => ({
      grid: { left: 48, right: 16, top: 16, bottom: 44 },
      xAxis: {
        type: "value",
        name: "Neighbours (k)",
        nameLocation: "middle",
        nameGap: 26,
        ...axis(c),
        splitLine: { show: false },
      },
      yAxis: { type: "value", scale: true, ...axis(c) },
      tooltip: {
        trigger: "axis",
        ...tooltip(c),
        formatter: (hits: { seriesName: string; marker: string; value: [number, number] }[]) =>
          [
            `${hits[0]?.value[0]} neighbours`,
            ...hits.map((h) => `${h.marker}${h.seriesName} <b>${score(h.value[1])}</b>`),
          ].join("<br/>"),
      },
      series: [
        {
          type: "line",
          name: "Unscaled",
          data: unscaled,
          symbol: "none",
          lineStyle: { color: c.raw, width: 1.5, type: "dashed" },
          itemStyle: { color: c.raw },
        },
        {
          type: "line",
          name: "Scaled",
          data: curve,
          symbol: "circle",
          symbolSize: (value: [number, number]) => (value[0] === best ? 12 : 8),
          lineStyle: { color: c.calibrated, width: 2 },
          itemStyle: { color: c.calibrated, borderColor: c.surface, borderWidth: 2 },
          label: {
            show: true,
            color: c.text,
            fontSize: 11,
            position: "top",
            distance: 6,
            formatter: ({ value }: { value: [number, number] }) =>
              value[0] === best ? `Chosen: ${best}` : "",
          },
        },
      ],
    }),
    [curve, unscaled, best],
  );
  return (
    <Chart
      option={option}
      label="Macro-F1 on the tuning period for each number of neighbours"
      legend={
        <div className="grid gap-1.5">
          <p className="text-muted text-xs">Best macro-F1 on the tuning period, for each k</p>
          <Legend
            items={[
              {
                key: "scaled",
                label: "Scaled signals, used here",
                color: "var(--chart-calibrated)",
              },
              { key: "unscaled", label: "Unscaled", color: "var(--chart-raw)", dashed: true },
            ]}
          />
        </div>
      }
      exportName="K-NN neighbours"
      table={() => ({
        head: ["Neighbours", "Macro-F1, scaled", "Macro-F1, unscaled"],
        rows: curve.map(([k, f], i) => [k, score(f), score(unscaled[i]?.[1])]),
      })}
    />
  );
}

function Scores({ reports }: { reports: Record<string, Report> }) {
  const rows = Object.entries(reports).sort((a, b) => b[1].macro_f1 - a[1].macro_f1);
  return (
    <table className="w-full text-left">
      <thead className="text-muted text-xs">
        <tr className="border-b">
          <th scope="col" className="py-2 pr-4 pl-5 font-medium">
            Model
          </th>
          <th scope="col" className="px-4 py-2 text-right font-medium">
            Macro-F1
          </th>
          <th scope="col" className="py-2 pr-5 pl-4 text-right font-medium">
            Finds “high”
          </th>
        </tr>
      </thead>
      <tbody className="divide-y">
        {rows.map(([name, report]) => (
          <tr key={name} className={cx(!MODELS.includes(name) && "text-muted")}>
            <th scope="row" className="py-2.5 pr-4 pl-5 font-normal">
              {name}
            </th>
            <td className="num px-4 text-right">{score(report.macro_f1)}</td>
            <td className="num pr-5 pl-4 text-right">
              {percent(report.per_class.high?.recall ?? 0)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Monthly({ rows }: { rows: ClassifierRun["result"]["monthly"] }) {
  const option = useMemo(
    () => (c: Palette) => {
      const line = (name: string, color: string, key: "frozen" | "retrained", dash?: number[]) => ({
        type: "line",
        name,
        data: rows.map((r) => r[key]),
        symbol: "circle",
        symbolSize: 8,
        lineStyle: { color, width: 2, ...(dash && { type: dash }) },
        itemStyle: { color, borderColor: c.surface, borderWidth: 2 },
      });
      return {
        grid: { left: 48, right: 16, top: 16, bottom: 28 },
        xAxis: { type: "category", data: rows.map((r) => r.month), ...axis(c) },
        yAxis: { type: "value", min: 0, max: 1, ...axis(c) },
        tooltip: { trigger: "axis", ...tooltip(c), valueFormatter: (v: number) => score(v) },
        series: [
          line("Retrained every month", c.calibrated, "retrained"),
          line("Never retrained", c.reference, "frozen", [5, 3]),
        ],
      };
    },
    [rows],
  );
  return (
    <Chart
      option={option}
      label="Monthly macro-F1, with and without retraining"
      className="h-60"
      legend={
        <Legend
          items={[
            { key: "r", label: "Retrained every month", color: "var(--chart-calibrated)" },
            { key: "f", label: "Never retrained", color: "var(--chart-reference)", dashed: true },
          ]}
        />
      }
      exportName="K-NN by month"
      table={() => ({
        head: ["Month", "Hours", "Retrained", "Never retrained"],
        rows: rows.map((r) => [r.month, r.n, score(r.retrained), score(r.frozen)]),
      })}
    />
  );
}
