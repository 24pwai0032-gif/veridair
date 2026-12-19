"use client";

import { useStandard } from "@/components/ui/air";
import { cx } from "@/components/ui/primitives";
import type { Schemas } from "@/lib/api/client";
import { day, number } from "@/lib/format";

export type Day = Schemas["DayCategory"];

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

export function DayStrip({ days }: { days: Day[] }) {
  const look = useDayLook();
  const [first, last] = [days[0], days.at(-1)];
  if (!first || !last)
    return <p className="text-muted text-xs">No full days under this standard.</p>;
  return (
    <div>
      <ol className="flex gap-px" aria-label="Daily category">
        {days.map((d) => {
          const { color, label } = look(d);
          return (
            <li
              key={d.day}
              title={label}
              className={cx(
                "h-5 min-w-0 flex-1 first:rounded-l-sm last:rounded-r-sm",
                !d.certain && "hatched",
              )}
              style={{ backgroundColor: color }}
            >
              <span className="sr-only">{label}</span>
            </li>
          );
        })}
      </ol>
      <p className="text-muted mt-1 flex justify-between gap-3 text-xs">
        <span>{day(first.day)}</span>
        {days.some((d) => !d.certain) && (
          <span className="text-center">Striped: could be either side of the limit</span>
        )}
        <span>{day(last.day)}</span>
      </p>
    </div>
  );
}
