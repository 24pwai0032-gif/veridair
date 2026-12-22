"use client";

import { useEffect, useRef, useState } from "react";
import { type Theme, useTheme } from "@/components/shell/theme";
import { cx } from "@/components/ui/primitives";
import { number } from "@/lib/format";
import { graphicsReady, idle } from "@/lib/graphics";
import type { Place, Valley as Scene, ValleyColors } from "./valley-scene";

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
      const labels = new Map(
        [...parent.querySelectorAll<HTMLElement>("[data-place]")].map((e) => [e.dataset.place, e]),
      );
      const made = createValley(
        parent,
        JSON.parse(key) as Place[],
        colors(latest.current.theme),
        land,
        (id, x, y) => {
          const label = labels.get(id);
          if (!label) return;
          const half = label.offsetWidth / 2;
          const safe = Math.min(Math.max(x, half), parent.clientWidth - half);
          label.style.transform = `translate(${safe.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
          label.style.opacity = "1";
        },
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
        "relative size-full touch-pan-y select-none [&>canvas]:mask-x-from-94% [&>canvas]:mask-b-from-82%",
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
            !flat && "absolute top-0 left-0 opacity-0",
            p.id === picked ? "bg-solid text-text shadow-lg" : "text-text hover:bg-surface",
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
