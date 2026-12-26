import type { ReactNode } from "react";
import { cx, Panel } from "@/components/ui/primitives";
import { percent, plural, roundUp, steps } from "@/lib/format";
import { type Judged, rough } from "@/lib/world/air";
import { CATEGORIES, categoryOf, WHO } from "@/lib/world/bands";
import { kmAround } from "@/lib/world/geo";
import { ELSEWHERE, type Kind, regionOf, testsLike } from "@/lib/world/judge";
import type { Place } from "@/lib/world/places";
import type { WorldNow } from "@/lib/world/types";
import { distance, inTests } from "@/lib/world/words";

const LADDER: Record<Kind, string> = {
  monitors: "Official monitors near by",
  both: "Low-cost sensors, corrected with the air model",
  sensors: "Low-cost sensors, corrected",
  model: "Only the air model, corrected",
};

/** Small signs that differ in shape, for what each source says by itself. */
const SIGNS = {
  sensors: "M6 1.5 11 10.5H1z",
  model: "M6 .8 11.2 6 6 11.2.8 6z",
};
const Sign = ({ of, className }: { of: keyof typeof SIGNS; className?: string }) => (
  <svg aria-hidden viewBox="0 0 12 12" className={cx("size-3 shrink-0", className)}>
    <path d={SIGNS[of]} fill="var(--bg)" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

/** What the number rests on, and how far such numbers were from the truth where we could check. */
export function Sure({
  place,
  now,
  everywhere,
  className,
}: {
  place: Place;
  now: Judged;
  everywhere: WorldNow | undefined;
  className?: string;
}) {
  const { kind, evidence, used } = now;
  const tests = testsLike(kind, place, evidence);
  const own = regionOf(place);
  /** A kind that could only be tested elsewhere says little about this region. */
  const foreign = (one: Kind) => tests[one].region === ELSEWHERE && own !== ELSEWHERE;
  const rows: Kind[] = ["monitors", kind === "sensors" ? "sensors" : "both", "model"];
  const nearest = Math.min(
    ...(everywhere?.lights ?? [])
      .filter(([, , , official]) => official > 0)
      .map(([lon, lat]) => kmAround(place, { lat, lon })),
  );
  const better = kind !== "monitors" && !foreign(kind) && !foreign("monitors");
  const ends = [categoryOf(now.low), categoryOf(now.high)] as const;
  return (
    <Panel title="How sure is this number?" className={className}>
      <div id="sure" className="grid scroll-mt-20 gap-x-14 gap-y-8 lg:grid-cols-[7fr_5fr]">
        <div>
          <Scale now={now} />
          <dl className="mt-5 grid gap-2">
            <Row
              sign={<span className="size-3 rounded-full bg-current" />}
              value={`${rough(now.value)} µg/m³`}
              more={`${rough(now.low)} to ${rough(now.high)}`}
            >
              {kind === "monitors"
                ? used.length > 1
                  ? `The middle one of ${used.length} official monitors, as measured`
                  : "The official monitor, as measured"
                : "This number, corrected"}
            </Row>
            {evidence.sensors !== undefined && (
              <Row sign={<Sign of="sensors" />} value={`${rough(evidence.sensors)} µg/m³`}>
                {plural(evidence.count ?? 0, "low-cost sensor")}
                {kind === "monitors" ? " beside them" : ""}, as they read
              </Row>
            )}
            {evidence.model !== undefined && (
              <Row sign={<Sign of="model" />} value={`${rough(evidence.model)} µg/m³`}>
                The air model, as it is
              </Row>
            )}
          </dl>
          <p className="text-muted mt-4 max-w-[62ch]">
            {ends[0].code === ends[1].code
              ? `The whole range is “${ends[0].label}”.`
              : `The range goes from “${ends[0].label}” to “${ends[1].label}”.`}{" "}
            All values are averages of the last 24 hours.
          </p>
        </div>
        <div>
          <h3 className="text-xs font-medium">How far off such numbers usually are</h3>
          <ol className="mt-3 grid gap-3.5">
            {rows.map((one) => (
              <li
                key={one}
                aria-current={one === kind || undefined}
                className={one === kind ? "" : "text-muted"}
              >
                <span className="flex items-baseline justify-between gap-4">
                  <span className={one === kind ? "font-medium" : ""}>
                    {LADDER[one]}
                    {one === kind && ": this number"}
                  </span>
                  <span className="num whitespace-nowrap">
                    {foreign(one) && one !== kind ? "not tested" : percent(tests[one].error)}
                  </span>
                </span>
                <span aria-hidden className="bg-surface-2 mt-1.5 block h-1.5 rounded-full">
                  {(!foreign(one) || one === kind) && (
                    <span
                      className={cx(
                        "block h-full rounded-full",
                        one === kind ? "bg-text" : "bg-raw",
                      )}
                      style={{ width: percent(Math.min(tests[one].error / 0.6, 1)) }}
                    />
                  )}
                </span>
              </li>
            ))}
          </ol>
          <div className="mt-5 grid gap-2">
            <p>{inTests(place, tests[kind])}</p>
            {kind !== "monitors" && nearest < Infinity && (
              <p>
                The nearest official monitor with open live data is {distance(nearest)} away.
                {better &&
                  tests.monitors.error < tests[kind].error &&
                  ` One in ${place.name} would cut the usual error from ${percent(tests[kind].error)} to ${percent(tests.monitors.error)}.`}
              </p>
            )}
          </div>
        </div>
      </div>
    </Panel>
  );
}

function Row({
  sign,
  value,
  more,
  children,
}: {
  sign: ReactNode;
  value: string;
  more?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3">
      <dt className={cx("flex items-center gap-3", more ? "font-medium" : "text-muted")}>
        <span className="text-text grid w-3 shrink-0 place-items-center">{sign}</span>
        <span>{children}</span>
      </dt>
      <dd className="num ml-auto text-right whitespace-nowrap">
        {value}
        {more && <span className="text-muted ml-2 max-sm:block">{more}</span>}
      </dd>
    </div>
  );
}

/** All that is known, on one scale: the range, the number in it, and what each source says. */
function Scale({ now }: { now: Judged }) {
  const { sensors, model } = now.evidence;
  const end = roundUp(Math.max(now.high, sensors ?? 0, model ?? 0, 20) * 1.02);
  const at = (value: number) => `${(100 * Math.min(value, end)) / end}%`;
  return (
    <div aria-hidden className="relative mt-1">
      <div className="relative h-24">
        <span
          className="absolute top-0 bottom-0 border-l border-dashed border-current opacity-50"
          style={{ left: at(WHO.limit) }}
        />
        <span
          className="text-muted absolute top-0 ml-1.5 text-xs whitespace-nowrap"
          style={{ left: at(WHO.limit) }}
        >
          WHO limit for a day: {WHO.limit}
        </span>
        <span
          className="absolute top-7 h-8 rounded-sm border-x-2 border-current bg-current/12"
          style={{ left: at(now.low), width: at(now.high - now.low) }}
        />
        {sensors !== undefined && (
          <span className="absolute top-17 -translate-x-1/2" style={{ left: at(sensors) }}>
            <Sign of="sensors" />
          </span>
        )}
        {model !== undefined && (
          <span className="absolute top-17 -translate-x-1/2" style={{ left: at(model) }}>
            <Sign of="model" />
          </span>
        )}
        <span
          className="absolute top-11 size-3.5 -translate-1/2 rounded-full bg-current shadow-[0_0_0_5px_color-mix(in_srgb,currentColor_22%,transparent),0_0_24px_6px_color-mix(in_srgb,currentColor_40%,transparent)]"
          style={{ left: at(now.value) }}
        />
        {CATEGORIES.filter((band) => band.from < end).map((band, i) => (
          <span
            key={band.code}
            className="absolute bottom-0 h-1.5 rounded-full"
            style={{
              left: at(band.from),
              width: `calc(${at(Math.min(CATEGORIES[i + 1]?.from ?? end, end) - band.from)} - 2px)`,
              background: band.color,
            }}
          />
        ))}
      </div>
      <div className="num text-muted relative mt-1.5 h-4 text-xs">
        {steps(end).map((value, i, all) => (
          <span
            key={value}
            className={cx(
              "absolute",
              i === all.length - 1 && value === end
                ? "-translate-x-full"
                : i > 0 && "-translate-x-1/2",
            )}
            style={{ left: at(value) }}
          >
            {value}
          </span>
        ))}
      </div>
    </div>
  );
}
