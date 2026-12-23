"use client";

import { useEffect, useRef, useState } from "react";
import { type Theme, useTheme } from "@/components/shell/theme";
import { cx } from "@/components/ui/primitives";
import { number } from "@/lib/format";
import { graphicsReady, idle } from "@/lib/graphics";
import { stack } from "@/lib/labels";
import type { Place, Tip, Valley as Scene, ValleyColors } from "./valley-scene";

export type ValleyPlace = Place & { name: string; label: string };

function colors(theme: Theme): ValleyColors {
  const css = getComputedStyle(document.documentElement);
  const read = (name: string) => css.getPropertyValue(name).trim();
  return {
    line: read("--terrain-line"),
    ground: read("--terrain"),
    alert: read("--danger"),
    none: read("--muted"),
    day: theme === "light",
  };
}

/** Moves the labels along with their columns. Labels of neighbouring sites stack up. */
function labeller(parent: HTMLElement) {
  const labels = new Map(
    [...parent.querySelectorAll<HTMLElement>("[data-place]")].map((e) => [e.dataset.place, e]),
  );
  const order: number[] = [];
  const raised: number[] = [];
  return (tips: Tip[], still: boolean) => {
    const seen = tips.flatMap((tip) => {
      const label = labels.get(tip.id);
      if (!label) return [];
      const [width, height] = [label.offsetWidth, label.offsetHeight];
      const x = Math.min(Math.max(tip.x, width / 2), parent.clientWidth - width / 2);
      return [{ ...tip, x, lean: tip.x - x, label, width, height }];
    });
    const placed = stack(seen, order).map((goal, i) => {
      const wanted = seen[i]!.y - goal;
      const now = raised[i];
      const rise = still || now === undefined ? wanted : now + (wanted - now) * 0.15;
      raised[i] = rise;
      return { ...seen[i]!, low: seen[i]!.y - rise };
    });
    for (const { label, x, y, lean, low } of placed) {
      // A raised label has a line down to its column, or to the next label on the way.
      const below = placed.filter(
        (o) => o.low > low + 1 && Math.abs(o.x - x - lean) < o.width / 2 + 2,
      );
      const line = Math.min(y, ...below.map((o) => o.low - o.height)) - low;
      label.style.transform = `translate(${x.toFixed(1)}px, ${low.toFixed(1)}px) translate(-50%, -100%)`;
      label.style.setProperty("--line", `${line > 8 ? line.toFixed(1) : 0}px`);
      label.style.setProperty("--lean", `${lean.toFixed(1)}px`);
      label.style.opacity = "1";
    }
  };
}

/** The network in 3D. Its labels are real buttons, so it works by keyboard and without WebGL. */
export function Valley({
  places,
  picked,
  onPick,
}: {
  places: ValleyPlace[];
  picked: string | null;
  onPick: (id: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | null>(null);
  const theme = useTheme();
  const latest = useRef({ picked, theme });
  const [flat, setFlat] = useState(false);
  // Refetching the same values must not build the scene again.
  const key = JSON.stringify(places);

  useEffect(() => {
    latest.current.picked = picked;
    scene.current?.pick(picked);
  }, [picked]);
  useEffect(() => {
    latest.current.theme = theme;
    scene.current?.paint(colors(theme));
  }, [theme]);

  useEffect(() => {
    let gone = false;
    void (async () => {
      const { createValley, terrain } = await import("./valley-scene");
      await graphicsReady();
      const land = terrain(colors(latest.current.theme));
      await idle();
      const parent = box.current;
      if (gone || !parent) return;
      const made = createValley(
        parent,
        JSON.parse(key) as Place[],
        colors(latest.current.theme),
        land,
        labeller(parent),
        () => (parent.dataset.drawn = ""), // for the speed test
      );
      if (!made) {
        parent.dataset.drawn = "";
        return setFlat(true);
      }
      made.pick(latest.current.picked);
      made.paint(colors(latest.current.theme)); // it may have changed since the ground was made
      scene.current = made;
    })();
    return () => {
      gone = true;
      scene.current?.dispose();
      scene.current = null;
    };
  }, [key]);

  return (
    <div
      ref={box}
      className={cx(
        "relative size-full touch-pan-y select-none",
        flat ? "flex flex-wrap content-center gap-3" : "cursor-grab active:cursor-grabbing",
      )}
    >
      {places.map((p) => (
        <button
          key={p.id}
          type="button"
          data-place={p.id}
          aria-pressed={p.id === picked}
          aria-label={`${p.name}: ${p.label}`}
          onClick={() => onPick(p.id)}
          className={cx(
            "rounded-sm px-2 py-1 text-center leading-tight whitespace-nowrap transition-colors duration-150",
            !flat &&
              "absolute top-0 left-0 opacity-0 after:absolute after:top-full after:left-[calc(50%+var(--lean,0px))] after:h-(--line) after:w-px after:bg-current after:opacity-40",
            p.id === picked ? "bg-solid text-text shadow-lg" : "text-text halo hover:bg-surface",
          )}
        >
          <span className="num block text-base font-medium">{number(p.value)}</span>
          <span className={cx("text-[11px]", p.id === picked ? "block" : "hidden md:block")}>
            {p.name}
          </span>
        </button>
      ))}
    </div>
  );
}
