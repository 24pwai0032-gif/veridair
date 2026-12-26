import { CategoryMark, useStandard } from "@/components/ui/air";
import type { Schemas } from "@/lib/api/client";
import { dateFormat, number } from "@/lib/format";
import { smoothPath } from "@/lib/svg";

const [W, H] = [1000, 120];
const weekday = dateFormat({ weekday: "long" });

/** The last days as one line, each day under its own average. The newest day glows. */
export function WeekCurve({ days, name }: { days: Schemas["DayCategory"][]; name: string }) {
  const { categories } = useStandard();
  if (days.length < 2)
    return <p className="text-muted text-sm">A line appears here after two full days of data.</p>;
  const means = days.map((d) => d.mean);
  const [low, high] = [Math.min(...means), Math.max(...means)];
  const x = (i: number) => ((i + 0.5) / days.length) * W;
  const y = (v: number) => H - 22 - ((v - low) / (high - low || 1)) * (H - 44);
  const dots = means.map((v, i): [number, number] => [x(i), y(v)]);
  const line = smoothPath([[0, dots[0]![1]], ...dots, [W, dots.at(-1)![1]]]);
  const [endX, endY] = dots.at(-1)!;
  const columns = { gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` };
  return (
    <figure aria-label={`Daily averages at ${name}`}>
      <ol className="grid" style={columns}>
        {days.map((d, i) => {
          const category = d.category ? categories.get(d.category) : undefined;
          const newest = i === days.length - 1;
          return (
            <li key={d.day} className="grid justify-items-center gap-1 text-center">
              <span className={`num text-lg md:text-2xl ${newest ? "font-medium" : "font-light"}`}>
                {number(d.mean)}
              </span>
              <span className="flex items-center gap-1.5 text-xs">
                <CategoryMark category={category} size={10} />
                <span className="sr-only">{category?.label ?? "No category"}, </span>
                <span className={newest ? "" : "text-muted"}>
                  <span className="lg:hidden">{weekday(d.day).slice(0, 3)}</span>
                  <span className="hidden lg:inline">{weekday(d.day)}</span>
                </span>
              </span>
            </li>
          );
        })}
      </ol>
      <div aria-hidden className="relative mt-1 h-20 md:h-28">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="size-full">
          <defs>
            <linearGradient id="week-line">
              <stop offset="0" stopColor="var(--glow)" stopOpacity="0.05" />
              <stop offset="0.35" stopColor="var(--glow)" stopOpacity="0.55" />
              <stop offset={endX / W} stopColor="var(--glow)" />
              <stop offset="1" stopColor="var(--glow)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="week-air" x2="0" y2="1">
              <stop offset="0.1" stopColor="var(--glow)" stopOpacity="0.26" />
              <stop offset="1" stopColor="var(--glow)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={`${line}V${H}H0Z`} fill="url(#week-air)" />
          <path
            d={line}
            fill="none"
            stroke="url(#week-line)"
            strokeWidth="2.5"
            vectorEffect="non-scaling-stroke"
          />
          <line
            x1={endX}
            x2={endX}
            y1={endY}
            y2={H}
            stroke="var(--glow)"
            strokeOpacity="0.4"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <span
          className="absolute size-3 -translate-1/2 rounded-full bg-(--glow) shadow-[0_0_0_5px_color-mix(in_srgb,var(--glow)_22%,transparent),0_0_28px_8px_color-mix(in_srgb,var(--glow)_45%,transparent)]"
          style={{ left: `${(endX / W) * 100}%`, top: `${(endY / H) * 100}%` }}
        />
      </div>
    </figure>
  );
}
