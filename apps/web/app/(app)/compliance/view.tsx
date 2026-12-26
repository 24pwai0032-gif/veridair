"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useDayLook } from "@/components/sensor/day-strip";
import { CategoryMark, RangeBar, useStandard } from "@/components/ui/air";
import { Icon } from "@/components/ui/icons";
import {
  Badge,
  ButtonLink,
  cx,
  Empty,
  Loaded,
  PageHeader,
  Panel,
  Skeleton,
} from "@/components/ui/primitives";
import { dateFormat, number, plural, POLLUTANTS, shortName, unitLabel } from "@/lib/format";
import { q, type Compliance, type Standard } from "@/lib/queries";
import { useScope } from "@/lib/scope";
import { Skyline } from "./skyline";

type Row = Compliance["rows"][number];
type Day = Compliance["days"][number];

const BASIS = {
  reference: { label: "Reference", tone: "success", icon: "check" },
  calibrated: { label: "Calibrated sensor", tone: "success", icon: "check" },
  uncalibrated: { label: "Uncalibrated sensor", tone: "warning", icon: "alert" },
} as const;
const AVERAGING: Record<string, string> = { "1h": "hourly", "8h": "8-hour", "24h": "daily" };

/** The room of the bars, which is kept while they load. */
const BARS = "-mt-6 h-[300px] sm:h-[400px] lg:-mt-16 lg:h-[460px]";

const question = (standard: Standard) =>
  `How many days were over the ${shortName(standard.name)} limit at each site, and how sure is each count?`;

export function CompliancePage() {
  const { range, standard, href } = useScope();
  const { chosen, pending } = useStandard();
  const compliance = useQuery(q.compliance(standard, range));
  return (
    <div className="grid gap-5">
      <PageHeader
        title="Compliance"
        lead="Days over the limit at each site, with the lowest and highest count the sensors’ error ranges allow."
      >
        {chosen ? (
          <ButtonLink
            icon="agent"
            href={href(`/agent?ask=${encodeURIComponent(question(chosen))}`)}
          >
            Explain
          </ButtonLink>
        ) : (
          pending && <Skeleton className="h-9 w-26 rounded-full" />
        )}
      </PageHeader>
      {pending && <Skeleton className="h-9 max-w-72 sm:h-4" />}
      {chosen && (
        <p className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:min-h-4">
          <a
            href={chosen.source_url}
            target="_blank"
            rel="noreferrer"
            className="text-text halo underline decoration-dotted underline-offset-2"
          >
            {chosen.name}
          </a>
          <span className="text-text halo inline-flex items-center gap-1">
            <Icon
              name={chosen.verified ? "check" : "alert"}
              size={14}
              className={chosen.verified ? "text-success" : "text-warning"}
            />
            {chosen.verified ? "Checked against the official source" : "Unverified standard"}
          </span>
        </p>
      )}
      <Loaded
        query={compliance}
        skeleton={
          <>
            <div className={BARS} />
            <Skeleton className="h-96" />
          </>
        }
      >
        {(data) =>
          data.rows.length ? (
            <>
              <Skyline data={data} className={BARS} />
              <Limits rows={data.rows} />
              <Calendar data={data} />
            </>
          ) : (
            <Panel>
              <Empty title="Nothing to compare in these dates">
                A day counts once at least 18 of its 24 hours were measured. Try a longer date range
                or another standard.
              </Empty>
            </Panel>
          )
        }
      </Loaded>
    </div>
  );
}

function Limits({ rows }: { rows: Row[] }) {
  return (
    <Panel title="Days over the limit" flush>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-left">
          <thead className="text-muted text-xs">
            <tr className="border-b">
              {["Site", "Limit", "Days over", "Possible range", "Days measured", "Based on"].map(
                (h) => (
                  <th key={h} scope="col" className="px-4 py-2 font-medium first:pl-5 last:pr-5">
                    {h}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((r) => {
              const basis = BASIS[r.basis];
              const over = r.allowed_per_year != null && r.exceedance_days > r.allowed_per_year;
              return (
                <tr key={`${r.site_id}${r.pollutant}`}>
                  <th scope="row" className="py-2.5 pr-4 pl-5 font-medium">
                    {r.site_name}
                    <span className="text-muted ml-2 font-normal">{POLLUTANTS[r.pollutant]}</span>
                  </th>
                  <td className="text-muted px-4 text-xs whitespace-nowrap">
                    <span className="num text-text">{number(r.limit)}</span> {unitLabel(r.unit)},{" "}
                    {AVERAGING[r.averaging] ?? r.averaging}
                  </td>
                  <td className="px-4">
                    <span className={cx("num text-base", over && "text-danger")}>
                      {r.exceedance_days}
                    </span>
                    {r.allowed_per_year != null && (
                      <span className="text-muted block text-xs">
                        {r.allowed_per_year} allowed a year
                      </span>
                    )}
                  </td>
                  <td className="w-40 px-4 xl:w-56">
                    {r.basis === "uncalibrated" ? (
                      <span className="text-muted text-xs">Unknown</span>
                    ) : (
                      <>
                        <span className="num text-xs">
                          {r.exceedance_days_low === r.exceedance_days_high
                            ? `Exactly ${r.exceedance_days}`
                            : `${r.exceedance_days_low} to ${r.exceedance_days_high}`}
                        </span>
                        <RangeBar
                          low={r.exceedance_days_low}
                          value={r.exceedance_days}
                          high={r.exceedance_days_high}
                          of={r.days_with_data}
                        />
                      </>
                    )}
                  </td>
                  <td className="num px-4">{r.days_with_data}</td>
                  <td className="pr-5 pl-4">
                    <Badge tone={basis.tone} icon={basis.icon}>
                      {basis.label}
                    </Badge>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.some((r) => r.basis === "uncalibrated") && (
        <p className="text-muted border-t px-5 py-2.5 text-xs">
          An uncalibrated sensor has no error range, so its count could be far off in either
          direction.
        </p>
      )}
    </Panel>
  );
}

function Calendar({ data }: { data: Compliance }) {
  const { chosen, index } = useStandard();
  const look = useDayLook();
  const rows = useMemo(() => {
    const byKey = new Map<string, Day[]>();
    for (const d of data.days) {
      const key = `${d.site_id}${d.pollutant}`;
      byKey.set(key, [...(byKey.get(key) ?? []), d]);
    }
    return data.rows.map((r) => ({ ...r, days: byKey.get(`${r.site_id}${r.pollutant}`) ?? [] }));
  }, [data]);
  const legend = (chosen?.kind === "guideline" ? chosen : index)?.categories ?? [];

  return (
    <Panel title="Calendar">
      <ul className="text-muted mb-4 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {legend.map((c, rank) => (
          <li key={c.code} className="flex items-center gap-1.5">
            <CategoryMark category={{ ...c, rank }} size={10} /> {c.label}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span aria-hidden className="bg-muted hatched inline-block size-2.5" /> Could be either
          side of the limit
        </li>
      </ul>
      <div className="flex flex-wrap gap-x-10 gap-y-6">
        {rows.map((r) => (
          <section key={`${r.site_id}${r.pollutant}`} className="max-w-full min-w-36">
            <h3 className="mb-1.5 text-xs font-medium">
              {r.site_name} <span className="text-muted">{POLLUTANTS[r.pollutant]}</span>
            </h3>
            <Weeks days={r.days} look={look} />
          </section>
        ))}
      </div>
    </Panel>
  );
}

const DAY_MS = 86_400_000;
const monthName = dateFormat({ month: "short" });

/** Weeks run left to right and Monday is the top row, like a wall planner on its side. */
function Weeks({ days, look }: { days: Day[]; look: ReturnType<typeof useDayLook> }) {
  const first = days[0];
  const last = days.at(-1);
  if (!first || !last) return null;
  const start = Date.parse(first.day);
  const offset = (new Date(start).getUTCDay() + 6) % 7;
  const place = (iso: string) => Math.round((Date.parse(iso) - start) / DAY_MS) + offset;
  const weeks = Math.floor(place(last.day) / 7) + 1;
  const months = new Map<string, number>();
  for (const d of days) {
    const month = monthName(d.day);
    if (!months.has(month)) months.set(month, Math.floor(place(d.day) / 7) + 1);
  }
  // A month with only a week or two at the start has no room for its name.
  const [one, two] = [...months];
  if (one && two && two[1] - one[1] < 3) months.delete(one[0]);
  return (
    <div className="overflow-x-auto pb-1">
      <div
        className="grid w-max grid-flow-col gap-[3px]"
        style={{
          gridTemplateRows: "14px repeat(7, 13px)",
          gridTemplateColumns: `repeat(${weeks}, 13px)`,
        }}
        role="img"
        aria-label={`${plural(days.length, "day")} measured, ${days.filter((d) => d.exceeds).length} over the limit`}
      >
        {[...months].map(([month, column]) => (
          <span
            key={month}
            className="text-muted text-[10px] leading-none whitespace-nowrap"
            style={{ gridRow: 1, gridColumn: column }}
          >
            {month}
          </span>
        ))}
        {days.map((d) => {
          const { color, label } = look(d);
          const at = place(d.day);
          return (
            <span
              key={d.day}
              title={label}
              className={cx("rounded-[3px]", !d.certain && "hatched")}
              style={{
                backgroundColor: color,
                gridRow: (at % 7) + 2,
                gridColumn: Math.floor(at / 7) + 1,
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
