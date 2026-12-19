import { DemoWeek } from "@/components/marketing/demo-week";
import { ButtonLink } from "@/components/ui/primitives";
import demo from "@/lib/demo-week.json";
import { number, percent } from "@/lib/format";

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
  ["Collect", "Upload a CSV or link public OpenAQ stations."],
  ["Clean", "Faults and gaps are flagged. Nothing is deleted."],
  ["Calibrate", "Models learn from the past and are tested on later weeks."],
  ["Watch", "Each sensor is checked nightly for drift."],
  ["Share", "Publish a status page that anyone can read."],
];

export default function Landing() {
  return (
    <main className="flex-1">
      <section className="mx-auto max-w-6xl px-5 pt-10 pb-6 md:pt-16">
        <h1 className="max-w-[16ch] text-2xl leading-[1.1] font-semibold tracking-tight md:text-3xl">
          Verified air data, from any sensor.
        </h1>
        <p className="text-muted mt-4 max-w-[58ch] text-base">
          Low-cost air sensors react to heat and humidity, and they fade with age. Veridair corrects
          them against a reference, says how sure each reading is, and warns you when one can’t be
          trusted.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <ButtonLink href="/login?new=1" variant="primary" className="h-11 px-5">
            Start with your data
          </ButtonLink>
          <ButtonLink href="/status/demo" className="h-11 px-5">
            See a public status page
          </ButtonLink>
        </div>
      </section>

      <section aria-labelledby="week" className="mx-auto max-w-6xl px-5 pb-16">
        <h2 id="week" className="sr-only">
          One week, before and after calibration
        </h2>
        <DemoWeek />
      </section>

      <section className="bg-surface border-y">
        <div className="mx-auto grid max-w-6xl md:grid-cols-3 md:divide-x">
          {PROMISES.map(({ title, text, figure, meaning }) => (
            <div
              key={title}
              className="border-b px-5 py-10 last:border-b-0 md:border-b-0 md:px-8 md:first:pl-5"
            >
              <h2 className="text-lg font-semibold">{title}</h2>
              <p className="mt-2 max-w-[44ch]">{text}</p>
              <p className="mt-6">
                <span className="num text-xl font-medium">{figure}</span>
                <span className="text-muted block">{meaning}</span>
              </p>
            </div>
          ))}
        </div>
        <p className="text-muted mx-auto max-w-6xl px-5 pb-6 text-xs">
          Examples from the simulated demo network.
        </p>
      </section>

      <section className="mx-auto max-w-6xl px-5 py-16">
        <h2 className="text-xl font-semibold">From raw signal to public page</h2>
        <ol className="mt-8 grid gap-y-6 md:grid-cols-5">
          {STEPS.map(([title, text], i) => (
            <li key={title} className="relative pl-7 md:pt-7 md:pr-5 md:pl-0">
              <span
                aria-hidden
                className="bg-border absolute top-3 bottom-[-30px] left-[5px] w-px md:top-[5px] md:right-0 md:bottom-auto md:left-0 md:h-px md:w-full"
                hidden={i === STEPS.length - 1}
              />
              <span
                aria-hidden
                className="bg-bg border-link absolute top-1.5 left-0 size-[11px] rounded-full border-2 md:top-0"
              />
              <h3 className="font-medium">{title}</h3>
              <p className="text-muted mt-1 max-w-[32ch]">{text}</p>
            </li>
          ))}
        </ol>
        <ButtonLink href="/login?new=1" variant="primary" className="mt-12 h-11 px-5">
          Create your network
        </ButtonLink>
      </section>
    </main>
  );
}
