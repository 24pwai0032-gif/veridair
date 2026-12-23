"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { readingsArrived } from "./clock";
import { DATA_KEYS, q, type Sensor } from "./queries";

const MINUTE = 60_000;

/** The time of the newest reading that came in by itself. Null when no sensor has a live feed. */
export function newestLive(sensors: Sensor[] = []): number | null {
  const times = sensors.flatMap((s) =>
    s.feed && s.status === "active" && s.latest ? [Date.parse(s.latest.ts)] : [],
  );
  return times.length ? Math.max(...times) : null;
}

/** Looks for new readings every minute. When some have come in, every page loads them. */
export function useLive(standard: string, workspace: string | undefined): number | null {
  const client = useQueryClient();
  const { data } = useQuery({
    ...q.sensors(standard),
    enabled: Boolean(workspace),
    refetchInterval: ({ state }) => (newestLive(state.data) ? MINUTE : false),
  });
  const newest = newestLive(data);
  const seen = useRef<{ workspace?: string; newest: number | null }>({ newest: null });
  useEffect(() => {
    const before = seen.current;
    seen.current = { workspace, newest };
    if (before.workspace !== workspace || !before.newest || !newest || newest <= before.newest)
      return;
    readingsArrived();
    for (const key of DATA_KEYS)
      if (key !== "sensors") void client.invalidateQueries({ queryKey: [key] });
  }, [client, newest, workspace]);
  return newest;
}
