"use client";

import { useNow } from "@/lib/clock";
import { ago, dateTime } from "@/lib/format";

/** "4 min ago", which stays true while the page stays open. */
export function Age({ at }: { at: string }) {
  return (
    <time dateTime={at} title={dateTime(at)}>
      {ago(at, useNow())}
    </time>
  );
}
