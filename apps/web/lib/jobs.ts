"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError, stream, type Schemas } from "./api/client";
import { DATA_KEYS } from "./queries";

export type Job = Schemas["JobOut"];
const FINAL = new Set<Job["status"]>(["succeeded", "failed"]);

/** Follow a job to its end, reconnecting if the connection drops. */
export function useJob(jobId: string | null, onEnd?: (job: Job) => void) {
  const [state, setState] = useState<{ id: string; job?: Job; error?: string } | null>(null);
  const ended = useRef(onEnd);
  useEffect(() => {
    ended.current = onEnd;
  });

  useEffect(() => {
    if (!jobId) return;
    const abort = new AbortController();
    void (async () => {
      for (let attempt = 0; !abort.signal.aborted; attempt++) {
        try {
          for await (const { data } of stream(`/v1/jobs/${jobId}/events`, {
            signal: abort.signal,
          })) {
            const job = JSON.parse(data) as Job;
            attempt = 0;
            setState({ id: jobId, job });
            if (FINAL.has(job.status)) {
              ended.current?.(job);
              return;
            }
          }
        } catch (error) {
          if (abort.signal.aborted) return;
          const gone = error instanceof ApiError && error.status >= 400 && error.status < 500;
          if (gone || attempt >= 5) {
            setState({ id: jobId, error: "Lost contact with this job. Reload to check on it." });
            return;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
      }
    })();
    return () => abort.abort();
  }, [jobId]);

  const current = state && state.id === jobId ? state : null;
  return { job: current?.job ?? null, error: current?.error ?? null };
}

/** A job that brings readings or calibrations. When it succeeds, every page loads its data again. */
export function useDataJob(alsoChanged?: string) {
  const client = useQueryClient();
  const [jobId, setJobId] = useState<string | null>(null);
  const state = useJob(jobId, (job) => {
    if (job.status !== "succeeded") return;
    for (const key of alsoChanged ? [...DATA_KEYS, alsoChanged] : DATA_KEYS)
      void client.invalidateQueries({ queryKey: [key] });
  });
  const busy = Boolean(jobId) && !state.error && !FINAL.has(state.job?.status ?? "queued");
  return { ...state, jobId, setJobId, busy };
}
