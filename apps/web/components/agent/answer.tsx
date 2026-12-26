"use client";

import { useState } from "react";
import { Icon } from "@/components/ui/icons";
import { cx } from "@/components/ui/primitives";
import { blocks, type Live, type Step } from "@/lib/chat";
import { plural } from "@/lib/format";
import { StepDisplay } from "./step-display";

/** Shown while a tool runs. Afterwards the server's own summary takes over. */
const DOING: Record<string, string> = {
  list_sensors: "Looking through the sensors",
  get_series_stats: "Reading the measurements",
  get_drift_events: "Looking for drift",
  get_calibration: "Reading the calibration",
  explain_calibration: "Checking what the calibration uses",
  get_compliance: "Counting days over the limit",
  search_guidance: "Looking up official advice",
  query_readonly: "Running a query",
};

export function Question({ text }: { text: string }) {
  return (
    <h2 className="scroll-mt-32 text-base font-semibold [overflow-wrap:anywhere] whitespace-pre-wrap">
      {text}
    </h2>
  );
}

/** Browsers like to end a line in the middle of a date, at one of its hyphens. */
const unbroken = (text: string) =>
  text.split(/(\d{4}-\d\d-\d\d)/).map((part, i) =>
    i % 2 ? (
      <span key={i} className="whitespace-nowrap">
        {part}
      </span>
    ) : (
      part
    ),
  );

export function Answer({
  text,
  steps,
  withheld,
  error,
  state = "done",
}: {
  text: string;
  steps: Live["steps"];
  withheld: number;
  error?: string | null;
  state?: Live["state"];
}) {
  const thinking = state === "running" && !text && !steps.some((s) => "running" in s);
  return (
    <div className="mt-3 grid min-w-0 gap-3">
      {steps.length > 0 && <Steps steps={steps} />}
      {thinking && (
        <p className="text-muted flex items-center gap-2 text-sm">
          <Dot /> Thinking
        </p>
      )}
      {text && (
        <div className="grid max-w-[70ch] gap-2 text-[15px] leading-relaxed [overflow-wrap:anywhere]">
          {blocks(text).map((block, i) =>
            block.kind === "list" ? (
              <ul key={i} className="grid list-disc gap-1 pl-5">
                {block.items.map((item, j) => (
                  <li key={j}>{unbroken(item)}</li>
                ))}
              </ul>
            ) : (
              <p key={i}>{unbroken(block.text)}</p>
            ),
          )}
        </div>
      )}
      {withheld > 0 && (
        <p className="text-muted flex items-start gap-2 text-xs">
          <Icon name="info" size={14} className="text-info mt-px" />
          {plural(withheld, "sentence")} left out: a number in {withheld === 1 ? "it" : "each"}{" "}
          didn’t come from your data.
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger flex items-start gap-2">
          <Icon name="alert" size={16} className="mt-0.5" /> {error}
        </p>
      )}
      {state === "stopped" && !error && <p className="text-muted text-xs">Stopped.</p>}
    </div>
  );
}

const Dot = () => (
  <span
    aria-hidden
    className="bg-link inline-block size-1.5 animate-[breathe_1.2s_ease-in-out_infinite] rounded-full"
  />
);

function Steps({ steps }: { steps: Live["steps"] }) {
  // Charts are worth seeing at once. Tables mostly repeat the answer, so they wait for a click.
  const chart = steps.findLast((s) => "display" in s && s.display?.kind === "line_chart")?.id;
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const open = picked === undefined ? chart : picked;
  const shown = steps.find((s): s is Step => s.id === open && "display" in s);
  return (
    <div className="grid min-w-0 gap-2">
      <ul className="flex flex-wrap gap-1.5" aria-label="What was looked up">
        {steps.map((step) => (
          <li key={step.id}>
            {"running" in step ? (
              <span className="text-muted inline-flex min-h-7 items-center gap-2 rounded-full border px-2.5 text-xs">
                <Dot /> {DOING[step.name] ?? "Looking at the data"}
              </span>
            ) : (
              <Chip
                step={step}
                open={step.id === open}
                toggle={() => setPicked(step.id === open ? null : step.id)}
              />
            )}
          </li>
        ))}
      </ul>
      {shown?.display && (
        <div className="min-w-0 rounded-sm border px-3 py-2">
          <StepDisplay display={shown.display} />
        </div>
      )}
    </div>
  );
}

function Chip({ step, open, toggle }: { step: Step; open: boolean; toggle: () => void }) {
  const body = (
    <>
      <Icon
        name={step.ok ? "check" : "alert"}
        size={13}
        className={step.ok ? "text-success" : "text-warning"}
      />
      <span className="min-w-0 truncate">{step.summary}</span>
      <span className="num text-muted text-[11px]">{duration(step.ms)}</span>
    </>
  );
  const look =
    "inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-full border px-2.5 text-xs";
  if (!step.display) return <span className={look}>{body}</span>;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={toggle}
      className={cx(
        look,
        "transition-colors duration-150",
        open ? "bg-surface-2" : "hover:bg-surface-2",
      )}
    >
      {body}
    </button>
  );
}

const duration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
