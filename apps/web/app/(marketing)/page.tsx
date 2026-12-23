import { AirNow } from "@/components/marketing/air-now";
import { DemoWeek } from "@/components/marketing/demo-week";
import { Stream } from "@/components/three/stream";
import { ButtonLink } from "@/components/ui/primitives";
import demo from "@/lib/demo-week.json";
import { number, percent } from "@/lib/format";

/** The network whose public page is shown as the example. Next puts the value in at build time. */
const EXAMPLE = process.env.NEXT_PUBLIC_STATUS_PAGE || "demo";
const { exceeds, at_least, at_most, days } = demo.over_who;
const last = demo.points.at(-1)!;
// Every figure here is worked out by scripts/landing_data.py from the simulated demo network.
const PROMISES = [
  {
    title: "Calibrate",
    text: "Place any sensor beside a reference for four weeks. Veridair tests three models, keeps the best one, and gives every reading the range it could really be.",
    figure: `${number(last[2])} µg/m³`,
    meaning: `likely between ${number(last[3])} and ${number(last[4])}`,
  },
  {
    title: "Monitor",
    text: "Sensors fade without telling anyone. Veridair compares each one with its reference every night and says which are wrong, by how much and in which direction.",
    figure: `${percent(Math.abs(demo.bias_share))} too ${demo.bias_share < 0 ? "low" : "high"}`,
    meaning: "on a sensor that had started to fade",
  },
  {
    title: "Report",
    text: "Count the days over a WHO or EPA limit, along with the fewest and the most there could have been. Every limit links to the official document it came from.",
    figure: `${exceeds} of ${days} days`,
    meaning: `over the WHO limit, likely between ${at_least} and ${at_most}`,
  },
];

const STEPS = [
  ["Collect", "Follow live public sensors in any city, or upload your own readings."],
  ["Clean", "Faults and gaps are flagged. Nothing is deleted."],
  ["Calibrate", "Models learn from the past and are tested on later weeks."],
  ["Watch", "Each sensor is checked nightly for drift."],
  ["Share", "Publish a status page that anyone can read."],
];

export default function Landing() {
  return (
    <main className="flex-1">
      <section className="relative">
        <Stream className="pointer-events-none absolute inset-x-0 top-28 h-[340px] md:top-40 md:h-[420px] lg:top-10 lg:h-[620px]" />
        <div className="relative mx-auto flex min-h-[740px] max-w-6xl flex-col justify-between px-5 pt-6 pb-10 md:min-h-[800px] lg:min-h-[690px] lg:pt-10">
          <div className="grid gap-6">
            <h1 className="max-w-[12ch] text-3xl leading-[1.02] font-light md:text-4xl lg:text-5xl">
              Verified air data, from any sensor.
            </h1>
            <AirNow slug={EXAMPLE} />
          </div>
          <div className="flex flex-wrap items-end justify-between gap-x-12 gap-y-6">
            <p className="max-w-[46ch] text-base">
              Low-cost air sensors react to heat and humidity, and they fade with age. Veridair
              corrects them against a reference, says how sure each reading is, and warns you when
              one can’t be trusted.
            </p>
            <div className="flex flex-wrap gap-3">
              <ButtonLink href="/login?new=1" variant="primary" className="h-12 px-6">
                Start with your data
              </ButtonLink>
              <ButtonLink href={`/status/${EXAMPLE}`} className="h-12 px-6">
                See a public status page
              </ButtonLink>
            </div>
          </div>
        </div>
      </section>

      <section aria-labelledby="week" className="mx-auto max-w-6xl px-5 pb-16">
        <h2 id="week" className="sr-only">
          One week, before and after calibration
        </h2>
        <DemoWeek />
      </section>

      <section className="mx-auto max-w-6xl px-5">
        <div className="grid gap-5 md:grid-cols-3">
          {PROMISES.map(({ title, text, figure, meaning }) => (
            <div key={title} className="glass flex flex-col justify-between gap-10 rounded-md p-6">
              <p>
                <span className="num text-2xl font-light whitespace-nowrap">{figure}</span>
                <span className="text-muted mt-1 block">{meaning}</span>
              </p>
              <div>
                <h2 className="text-lg font-medium">{title}</h2>
                <p className="text-muted mt-2">{text}</p>
              </div>
            </div>
          ))}
        </div>
        <p className="text-muted mt-3 text-xs">Examples from the simulated demo network.</p>
      </section>

      <section className="mx-auto max-w-6xl px-5 py-16">
        <h2 className="text-2xl font-light">From raw signal to public page</h2>
        <ol className="glass mt-6 grid gap-y-6 rounded-md p-6 md:grid-cols-5">
          {STEPS.map(([title, text], i) => (
            <li key={title} className="relative pl-7 md:pt-7 md:pr-5 md:pl-0">
              <span
                aria-hidden
                className="bg-border absolute top-3 bottom-[-30px] left-[5px] w-px md:top-[5px] md:right-0 md:bottom-auto md:left-0 md:h-px md:w-full"
                hidden={i === STEPS.length - 1}
              />
              <span
                aria-hidden
                className="bg-solid border-link absolute top-1.5 left-0 size-[11px] rounded-full border-2 md:top-0"
              />
              <h3 className="font-medium">{title}</h3>
              <p className="text-muted mt-1 max-w-[32ch]">{text}</p>
            </li>
          ))}
        </ol>
        <ButtonLink href="/login?new=1" variant="primary" className="mt-8 h-12 px-6">
          Create your network
        </ButtonLink>
      </section>
    </main>
  );
}
