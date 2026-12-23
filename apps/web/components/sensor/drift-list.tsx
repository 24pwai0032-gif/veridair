"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { Badge, Button, Empty } from "@/components/ui/primitives";
import { toast, toastError } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { explainDrift } from "@/lib/drift";
import { day } from "@/lib/format";
import type { DriftEvent } from "@/lib/queries";
import { useScope } from "@/lib/scope";
import { useCanEdit } from "@/lib/session";

function useAcknowledge() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      unwrap(api.POST("/v1/drift/{event_id}/ack", { params: { path: { event_id: id } } })),
    onMutate: async (id) => {
      await client.cancelQueries({ queryKey: ["drift"] });
      const before = client.getQueriesData<DriftEvent[]>({ queryKey: ["drift"] });
      client.setQueriesData<DriftEvent[]>({ queryKey: ["drift"] }, (events) =>
        events?.map((e) => (e.id === id ? { ...e, acknowledged_at: new Date().toISOString() } : e)),
      );
      return { before };
    },
    onError: (error, _id, context) => {
      context?.before.forEach(([key, value]) => client.setQueryData(key, value));
      toastError(error);
    },
    onSuccess: () => toast("Marked as handled"),
    onSettled: () => {
      for (const key of ["drift", "sensors", "sensor", "overview"])
        void client.invalidateQueries({ queryKey: [key] });
    },
  });
}

export function DriftList({
  events,
  checked,
  named,
}: {
  events: DriftEvent[];
  /** Whether any of these sensors is calibrated: the others can't be checked. */
  checked: boolean;
  named?: boolean;
}) {
  const acknowledge = useAcknowledge();
  const canEdit = useCanEdit();
  const { href } = useScope();
  if (!events.length)
    return (
      <div className="px-5">
        {checked ? (
          <Empty title="No drift found">Calibrated sensors are checked every night.</Empty>
        ) : (
          <Empty title="Nothing to check yet">Drift is only checked in calibrated sensors.</Empty>
        )}
      </div>
    );
  return (
    <ol className="divide-y">
      {events.map((event) => (
        <li key={event.id} className="grid gap-x-4 gap-y-2 px-5 py-3 sm:grid-cols-[1fr_auto]">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {named && (
                <Link
                  href={href(`/sensors/${event.sensor_id}`)}
                  className="font-medium hover:underline"
                >
                  {event.sensor_name}
                </Link>
              )}
              <span className={named ? "text-muted text-xs" : "font-medium"}>
                {day(event.detected_at)}
              </span>
              {event.acknowledged_at ? (
                <Badge icon="check">Handled</Badge>
              ) : (
                <Badge tone={event.kind === "error_drift" ? "danger" : "warning"} icon="alert">
                  {event.kind === "error_drift" ? "Error too high" : "Inputs changed"}
                </Badge>
              )}
            </p>
            <p className="text-muted mt-1 max-w-[70ch] text-xs">{explainDrift(event)}</p>
          </div>
          {!event.acknowledged_at && canEdit && (
            <Button onClick={() => acknowledge.mutate(event.id)} className="justify-self-start">
              Mark as handled
            </Button>
          )}
        </li>
      ))}
    </ol>
  );
}
