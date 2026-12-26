import { useMemo } from "react";
import { CategoryMark } from "@/components/ui/air";
import { cx, Panel } from "@/components/ui/primitives";
import { dateFormat, percent } from "@/lib/format";
import { daysAround, type Judged, type Modelled, rough } from "@/lib/world/air";
import { WHO } from "@/lib/world/bands";
import type { Place } from "@/lib/world/places";
import type { PlaceAir } from "@/lib/world/types";

const weekday = dateFormat({ weekday: "short" });
const fullDay = dateFormat({ weekday: "long", day: "numeric", month: "long" });

type Column = { key: string; name: string; full: string; when: "past" | "now" | "coming" };

/** Each day's average with its range: a week back from sensors, and four days ahead from the model. */
export function Week({
  place,
  now,
  air,
  model,
  clock,
  className,
}: {
  place: Place;
  now: Judged;
  air: PlaceAir | undefined;
  model: Modelled | undefined;
  clock: number;
  className?: string;
}) {
  const days = useMemo(() => {
    const around = daysAround(place, air, model, clock).map(
      ({ date, coming, judged }): Column & { judged: Judged | null } => ({
        key: date,
        name: weekday(date),
        full: fullDay(date),
        when: coming ? "coming" : "past",
        judged,
      }),
    );
    const last = { key: "now", name: "Now", full: "Last 24 hours", when: "now", judged: now };
    return [...around.slice(0, 7), last as (typeof around)[number], ...around.slice(7)];
  }, [place, air, model, clock, now]);
  const end = Math.max(20, ...days.map((day) => day.judged?.high ?? 0)) * 1.04;
  // A square root leaves room for clean days beside very dirty ones.
  const up = (value: number) => Math.sqrt(value / end);
  const at = (value: number) => percent(up(value), 1);
  return (
    <Panel title="The past week, and the next four days" className={className}>
      <div aria-hidden className="relative max-md:-mx-2.5">
        <div className="grid grid-cols-12">
          {days.map(({ key, name, when, judged }) => (
            <div
              key={key}
              className={cx(
                "grid justify-items-center gap-1 rounded-t-sm pt-2 text-center",
                when === "now" && "bg-surface-2",
              )}
            >
              <span
                className={cx(
                  "num text-xs md:text-lg",
                  when === "now" ? "font-medium" : "font-light",
                  !judged && "text-muted",
                )}
              >
                {judged ? rough(judged.value) : "–"}
              </span>
              <span
                className={cx("flex items-center gap-1.5 text-xs", when !== "now" && "text-muted")}
              >
                <span className="max-md:hidden">
                  <CategoryMark category={judged?.category} size={9} />
                </span>
                {name}
              </span>
            </div>
          ))}
        </div>
        <div className="relative grid h-44 grid-cols-12 md:h-52">
          {days.map(({ key, when, judged }) => (
            <div
              key={key}
              className={cx("relative", when === "now" && "bg-surface-2 rounded-b-sm")}
            >
              {judged && (
                <>
                  <span
                    className={cx(
                      "absolute left-1/2 w-2.5 -translate-x-1/2 rounded-full md:w-3.5",
                      when === "coming" && "border border-dashed",
                    )}
                    style={{
                      bottom: at(judged.low),
                      height: percent(up(judged.high) - up(judged.low), 1),
                      borderColor: judged.category.color,
                      background:
                        when === "coming"
                          ? undefined
                          : `color-mix(in srgb, ${judged.category.color} 38%, transparent)`,
                    }}
                  />
                  <span
                    className="absolute left-1/2 size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border-2 shadow-[0_0_0_2px_var(--bg)] md:size-3.5"
                    style={{
                      bottom: at(judged.value),
                      borderColor: judged.category.color,
                      background: when === "coming" ? "var(--bg)" : judged.category.color,
                    }}
                  />
                </>
              )}
            </div>
          ))}
          <span
            className="absolute inset-x-0 border-t border-dashed border-current opacity-60"
            style={{ bottom: at(WHO.limit) }}
          />
        </div>
      </div>
      <p className="text-muted mt-4 flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
        <span className="inline-flex items-center gap-2">
          <span className="bg-muted/50 h-3.5 w-1.5 rounded-full" /> Range on nine days out of ten
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="border-muted size-2.5 rounded-full border-2" /> Forecast by the air
          model, which can miss by more
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="border-muted w-5 border-t border-dashed" /> WHO limit for a day:{" "}
          {WHO.limit} µg/m³
        </span>
      </p>
      <div className="sr-only">
        <table>
          <caption>Daily averages of PM2.5 in {place.name}, in µg/m³</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Average</th>
              <th scope="col">Range</th>
              <th scope="col">Category</th>
            </tr>
          </thead>
          <tbody>
            {days.map(({ key, full, when, judged }) => (
              <tr key={key}>
                <th scope="row">
                  {full}
                  {when === "coming" && ", forecast"}
                </th>
                <td>{judged ? rough(judged.value) : "Not enough data"}</td>
                <td>{judged && `${rough(judged.low)} to ${rough(judged.high)}`}</td>
                <td>{judged?.category.label}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
