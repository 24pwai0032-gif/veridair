"use client";

import { useNow } from "@/lib/clock";
import { ago } from "@/lib/format";
import { cx } from "./primitives";

const LATE = 3 * 3_600_000; // the server calls a sensor offline after this long

/** Says that readings arrive by themselves, and when the newest was taken. */
export function LiveBadge({ newest, className }: { newest: number; className?: string }) {
  const now = useNow();
  const late = now - newest > LATE;
  return (
    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap", className)}>
      <span
        aria-hidden
        className={cx("size-1.5 rounded-full", late ? "bg-warning" : "live-dot bg-success")}
      />
      <span className={late ? "text-warning" : "text-text font-medium"}>
        {late ? "No new readings" : "Live"}
      </span>
      <span className="text-muted">{ago(newest, now)}</span>
    </span>
  );
}
