import type { CSSProperties } from "react";
import { Hills } from "@/components/ui/hills";
import { cx } from "@/components/ui/primitives";
import { isRtl } from "@/lib/reports";

const BARS = [5, 8, 6, 11, 14, 9, 16, 12, 18, 13, 9, 15];

/**
 * A report as a thin book, in its own language. Urdu and Arabic books open to the other side. While
 * `done` is below 1 the book is still glass, and its cover fills with colour from below.
 */
export function Booklet({
  start,
  language,
  network,
  done = 1,
  className,
}: {
  start: string;
  language: string;
  network: string;
  done?: number;
  className?: string;
}) {
  const first = new Date(start);
  const say = (options: Intl.DateTimeFormatOptions) =>
    first.toLocaleDateString(language === "en" ? "en-GB" : language, {
      ...options,
      timeZone: "UTC",
    });
  const rtl = isRtl(language);
  return (
    <div className={cx("book-stand", className)} aria-hidden>
      <div
        className="book"
        dir={rtl ? "rtl" : "ltr"}
        lang={language}
        style={{ "--way": rtl ? -1 : 1, "--done": done } as CSSProperties}
      >
        <span className="back" />
        <span className="spine" />
        <span className="top" />
        <span className="page">
          <span className="block h-1.5 w-3/5 rounded-full bg-[#33424a]" />
          {[92, 86, 95, 60].map((width) => (
            <span
              key={width}
              className="mt-1.5 block h-0.5 rounded-full bg-[#b9bdba]"
              style={{ width: `${width}%` }}
            />
          ))}
          <span className="mt-4 flex h-12 items-end gap-[3px]">
            {BARS.map((bar, i) => (
              <span
                key={i}
                className={cx("flex-1", bar > 12 ? "bg-[#d9713a]" : "bg-[#7fb0b6]")}
                style={{ height: `${bar * 5}%` }}
              />
            ))}
          </span>
        </span>
        <span className="cover">
          <Hills month={first.getUTCMonth() + 1} className="ink" />
          <span className={cx("words", done === 1 && "text-white")}>
            <span className="text-[11px]">{network}</span>
            <span className="mt-1.5 text-[26px] leading-none font-light">
              {say({ month: "long" })}
            </span>
            <span className="num mt-1.5 text-sm">{say({ year: "numeric" })}</span>
          </span>
        </span>
      </div>
    </div>
  );
}
