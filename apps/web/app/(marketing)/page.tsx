import Link from "next/link";
import { AirNow } from "@/components/marketing/air-now";
import { Anywhere } from "@/components/marketing/anywhere";
import { ClearView } from "@/components/marketing/clear-view";
import { DemoWeek } from "@/components/marketing/demo-week";
import { ButtonLink } from "@/components/ui/primitives";
import { Tilt } from "@/components/ui/tilt";
import demo from "@/lib/demo-week.json";
import { number, percent } from "@/lib/format";
import { STUDY } from "@/lib/world/judge";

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
  [
    "Share",
    <>
      Publish a{" "}
      <Link href={`/status/${EXAMPLE}`} className="text-text underline underline-offset-2">
        status page
      </Link>{" "}
      that anyone can read.
    </>,
  ],
] as const;

export default function Landing() {
  return (
    <main className="flex-1">
      <section className="relative">
        <div className="relative mx-auto flex max-w-7xl flex-col justify-between gap-8 px-5 pt-4 pb-10 lg:min-h-[max(620px,calc(100svh-9rem))] lg:gap-10 lg:pt-10">
          <h1 className="halo max-w-[10ch] text-3xl leading-[1.02] font-light sm:text-4xl lg:text-5xl">
            Verified air data, from any sensor.
          </h1>
          <ClearView className="mb-24 h-[30svh] w-full lg:absolute lg:top-[17%] lg:right-5 lg:mb-0 lg:h-[46svh] lg:w-[44%]" />
          <div className="grid max-w-[30rem] gap-6">
            <p className="halo text-base lg:text-lg lg:leading-relaxed">
              Low-cost air sensors react to heat and humidity, and they fade with age. Veridair
              corrects them against a reference, says how sure each reading is, and warns you when
              one can’t be trusted.
            </p>
            <div className="flex flex-wrap gap-3">
              <ButtonLink href="/login?new=1" variant="primary" className="h-12 px-6">
                Start with your data
              </ButtonLink>
              <ButtonLink href="/world" className="h-12 px-6 backdrop-blur-md">
                See the air anywhere
              </ButtonLink>
            </div>
            <AirNow slug={EXAMPLE} />
          </div>
        </div>
      </section>

      <section
        aria-labelledby="anywhere"
        className="relative mx-auto grid max-w-7xl items-center gap-x-10 gap-y-7 px-5 pt-6 pb-16 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)] lg:pt-14 lg:pb-24"
      >
        <div className="halo max-w-[36rem] self-end">
          <h2 id="anywhere" className="text-3xl leading-[1.1] font-light lg:text-4xl">
            The air of any place, and how sure that is
          </h2>
          <p className="mt-5 text-base lg:text-lg lg:leading-relaxed">
            Choose any town on Earth. Veridair corrects the nearest public sensors with the help of
            an air model and shows the range that the truth lies in, nine times out of ten. It was
            tested on {STUDY.monitors.toLocaleString("en")} official monitors in cities that it
            hadn’t seen.
          </p>
        </div>
        <Anywhere />
      </section>

      <section aria-labelledby="week" className="arrives relative mx-auto max-w-7xl px-5 pb-16">
        <h2 id="week" className="sr-only">
          One week, before and after calibration
        </h2>
        <DemoWeek />
      </section>

      <section className="relative mx-auto max-w-7xl px-5">
        <div className="grid gap-5 md:grid-cols-3">
          {PROMISES.map(({ title, text, figure, meaning }) => (
            <div
              key={title}
              className="arrives grid grid-cols-1 md:row-span-2 md:grid-rows-subgrid"
            >
              <Tilt className="glass grid gap-12 rounded-md p-7 md:row-span-2 md:grid-rows-subgrid">
                <p className="lift">
                  <span className="num text-3xl leading-none font-light whitespace-nowrap md:text-2xl lg:text-3xl">
                    {figure}
                  </span>
                  <span className="text-muted mt-2 block">{meaning}</span>
                </p>
                <div>
                  <h2 className="text-xl font-light">{title}</h2>
                  <p className="text-muted mt-2">{text}</p>
                </div>
              </Tilt>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs">Examples from the simulated demo network.</p>
      </section>

      <section className="relative mx-auto max-w-7xl px-5 py-20">
        <h2 className="text-3xl font-light">From raw signal to public page</h2>
        <ol className="glass arrives mt-6 grid gap-y-6 rounded-md p-6 md:grid-cols-5">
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
