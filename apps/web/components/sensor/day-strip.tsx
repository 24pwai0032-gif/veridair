"use client";

import { useStandard } from "@/components/ui/air";
import { cx } from "@/components/ui/primitives";
import type { Schemas } from "@/lib/api/client";
import { day, number } from "@/lib/format";
import type { Range } from "@/lib/scope";

export type Day = Omit<Schemas["DayCategory"], "start">;

const DAY = 86_400_000;

/** A day's colour: its category, or within/above the limit when the standard is a guideline. */
export function useDayLook() {
  const { chosen, categories } = useStandard();
  const own = new Map(chosen?.categories.map((c) => [c.code, c]));
  return (d: Day) => {
    const category = d.category
      ? categories.get(d.category)
      : own.get(d.exceeds ? "exceeds" : "within");
    const doubt = d.certain ? "" : ". Could fall either side of the limit";
    return {
      color: category?.color ?? "var(--surface-2)",
      label: `${day(d.day)}: ${category?.label ?? "no data"}, ${number(d.mean)}${doubt}`,
    };
  };
}

/** The days under a chart of the same dates, each below its own hours. Days without data stay open. */
export function DayStrip({ days, range }: { days: Schemas["DayCategory"][]; range: Range }) {
  const look = useDayLook();
  const [from, to] = [Date.parse(range.from), Date.parse(range.to)];
  const at = (time: number) => Math.min(Math.max((time - from) / (to - from), 0), 1) * 100;
  if (!days.length)
    return <p className="text-muted text-xs">No full days to judge under this standard.</p>;
  return (
    <div>
      <ol
        className="bg-surface-2 relative h-5 overflow-hidden rounded-sm"
        aria-label="Daily category"
      >
        {days.map((d) => {
          const { color, label } = look(d);
          const start = Date.parse(d.start);
          const left = at(start);
          return (
            <li
              key={d.day}
              title={label}
              className={cx("absolute inset-y-0", !d.certain && "hatched")}
              style={{
                left: `${left}%`,
                width: `calc(${at(start + DAY) - left}% - 1px)`,
                backgroundColor: color,
              }}
            >
              <span className="sr-only">{label}</span>
            </li>
          );
        })}
      </ol>
      <p className="text-muted mt-1 text-xs">
        One block per day.
        {days.length < Math.floor((to - from) / DAY) && " Open: fewer than 18 hours of readings."}
        {days.some((d) => !d.certain) && " Striped: could be either side of the limit."}
      </p>
    </div>
  );
}
