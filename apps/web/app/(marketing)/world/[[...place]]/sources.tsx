import { cx } from "@/components/ui/primitives";
import { Linked } from "@/components/ui/credits";
import { INDEX, WHO } from "@/lib/world/bands";
import { STUDY } from "@/lib/world/judge";
import { WORLD } from "@/lib/credits";

const METHOD =
  "https://github.com/24pwai0032-gif/veridair/blob/main/docs/adr/014-any-place-in-the-world.md";

/** Where everything on the page comes from, and on what terms. */
export function Sources({ className }: { className?: string }) {
  const link = (href: string, text: string) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="hover:text-text underline underline-offset-2"
    >
      {text}
    </a>
  );
  return (
    <div className={cx("halo grid max-w-[110ch] gap-1.5 text-xs", className)}>
      <p>
        The ranges come from a study of {STUDY.days.toLocaleString("en")} days at{" "}
        {STUDY.monitors.toLocaleString("en")} official monitors.{" "}
        {link(METHOD, "How it was done, and what it can’t say")}. Categories follow the{" "}
        {link(INDEX.source_url, INDEX.name)}, and the limit for a day is from the{" "}
        {link(WHO.source_url, WHO.name)}.
      </p>
      <p>
        <Linked text={WORLD} />
      </p>
    </div>
  );
}
