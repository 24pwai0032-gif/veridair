"use client";

import { Icon } from "./icons";
import { cx } from "./primitives";
import type { Job } from "@/lib/jobs";

/** Progress through a job's named stages. */
export function Stepper({
  stages,
  job,
  error,
}: {
  stages: string[];
  job: Job | null;
  error?: string | null;
}) {
  const failed = job?.status === "failed" || Boolean(error);
  const done = job?.status === "succeeded";
  const current = done ? stages.length : Math.max(stages.indexOf(job?.stage ?? ""), 0);
  const share = done ? 1 : (job?.progress ?? 0);
  return (
    <div className="grid gap-3">
      <ol className="flex flex-wrap gap-x-5 gap-y-2 text-xs">
        {stages.map((stage, i) => {
          const passed = i < current;
          const active = i === current && !failed;
          return (
            <li
              key={stage}
              aria-current={active ? "step" : undefined}
              className={cx(
                "flex items-center gap-1.5",
                passed || active ? "text-text" : "text-muted",
              )}
            >
              <span
                className={cx(
                  "grid size-4 place-items-center rounded-full border",
                  passed && "bg-primary text-on-primary border-transparent",
                  active && "border-link",
                )}
              >
                {passed && <Icon name="check" size={11} strokeWidth={3} />}
                {active && <span className="bg-link size-1.5 rounded-full" />}
              </span>
              {stage}
            </li>
          );
        })}
      </ol>
      <div
        role="progressbar"
        aria-label="Progress"
        aria-valuenow={Math.round(share * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="bg-surface-2 h-1.5 overflow-hidden rounded-full"
      >
        <div
          className={cx(
            "h-full w-full origin-left rounded-full transition-transform duration-200 ease-out",
            failed ? "bg-danger" : "bg-primary",
          )}
          style={{ transform: `scaleX(${share})` }}
        />
      </div>
      <p role="status" className={cx("min-h-5 text-sm", failed ? "text-danger" : "text-muted")}>
        {error ??
          job?.message ??
          (job?.status === "queued" || !job ? "Waiting for a free worker" : "")}
      </p>
    </div>
  );
}
