"use client";

import { useEffect, useRef, useSyncExternalStore, type PointerEvent } from "react";
import { cx } from "@/components/ui/primitives";
import { stack, tether } from "@/lib/labels";
import { type Place, scene } from "./scene";
import type { Tip } from "./world-scene";

type Edges = { left: number; right: number; top: number; bottom: number };
/** Whether a label lies over a part of the page, or closer to it than `room`. */
function over(label: Edges, { box, round }: { box: Edges; round: boolean }, room: number) {
  if (!round)
    return (
      label.left < box.right + room &&
      label.right > box.left - room &&
      label.top < box.bottom + room &&
      label.bottom > box.top - room
    );
  const [x, y] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
  const nearest = [
    Math.min(Math.max(x, label.left), label.right) - x,
    Math.min(Math.max(y, label.top), label.bottom) - y,
  ] as const;
  return Math.hypot(...nearest) < (box.right - box.left) / 2 + room;
}

/**
 * Moves the labels along with their columns. Labels of neighbouring sites stack up. They keep off
 * the parts of the page with `data-clear`, which can be "round".
 */
function labeller(parent: HTMLElement) {
  const labels = new Map(
    [...parent.querySelectorAll<HTMLElement>("[data-place]")].map((e) => [e.dataset.place, e]),
  );
  const covered = new Set<HTMLElement>();
  const order: number[] = [];
  const raised: number[] = [];
  return (tips: Tip[], still: boolean) => {
    const seen = tips.flatMap((tip) => {
      const label = labels.get(tip.id);
      if (!label) return [];
      const outside = tip.hidden || tip.x < 0 || tip.x > parent.clientWidth;
      label.style.visibility = outside ? "hidden" : "";
      if (outside) return [];
      const [width, height] = [label.offsetWidth, label.offsetHeight];
      const x = Math.min(Math.max(tip.x, width / 2 + 8), parent.clientWidth - width / 2 - 8);
      return [{ ...tip, x, lean: tip.x - x, label, width, height }];
    });
    const placed = stack(seen, order).map((goal, i) => {
      const wanted = seen[i]!.y - goal;
      const now = raised[i];
      const rise = still || now === undefined ? wanted : now + (wanted - now) * 0.15;
      raised[i] = rise;
      return { ...seen[i]!, low: seen[i]!.y - rise };
    });
    const parts = [...document.querySelectorAll<HTMLElement>("[data-clear]")].map((part) => ({
      box: part.getBoundingClientRect(),
      round: part.dataset.clear === "round",
    }));
    const { left, top } = parent.getBoundingClientRect();
    for (const one of placed) {
      const { label, x, lean, low, width, height } = one;
      const edges = {
        left: left + x - width / 2,
        right: left + x + width / 2,
        top: top + low - height,
        bottom: top + low,
      };
      // One that is hidden needs some more room to come back, so that it doesn't flicker.
      const room = covered.has(label) ? 10 : 2;
      const hide = label.ariaPressed !== "true" && parts.some((part) => over(edges, part, room));
      if (hide) covered.add(label);
      else covered.delete(label);
      label.toggleAttribute("data-covered", hide);
      const crossed = placed.some(
        (o) => o.label !== label && o.y < low && Math.abs(o.x + o.lean - x) < width / 2 + 8,
      );
      label.toggleAttribute("data-crossed", crossed); // the light of another site shines behind it
      label.style.transform = `translate(${x.toFixed(1)}px, ${low.toFixed(1)}px) translate(-50%, -100%)`;
      label.style.setProperty("--line", `${tether(one, placed).toFixed(1)}px`);
      label.style.setProperty("--lean", `${lean.toFixed(1)}px`);
      label.style.opacity = "1";
    }
  };
}

/**
 * The sites of the valley behind the page. They are real buttons, so they work by keyboard and where
 * there is no 3D. They move with the valley and lie behind everything that scrolls over it.
 */
export function Places({
  places,
  picked,
  onPick,
  sparse,
}: {
  places: Place[];
  picked: string | null;
  onPick: (id: string) => void;
  /** Leave out the other sites on a small screen. */
  sparse?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const { flat } = useSyncExternalStore(scene.subscribe, scene.get, scene.get);
  const held = useRef<number | null>(null);
  const names = places.map((p) => p.id).join();
  useEffect(() => {
    if (flat) return;
    const move = labeller(box.current!);
    scene.onTips = move;
    return () => void (scene.onTips === move && (scene.onTips = null));
  }, [names, flat]);

  const drag = {
    onPointerDown: (event: PointerEvent) => (held.current = event.clientX),
    onPointerMove: (event: PointerEvent) => {
      if (held.current === null || !event.buttons) return;
      const moved = event.clientX - held.current;
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
        if (Math.abs(moved) < 5) return; // still a click
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      held.current = event.clientX;
      scene.drag?.(-moved);
    },
    onPointerUp: () => (held.current = null),
    onPointerCancel: () => (held.current = null),
  };
  return (
    <div
      ref={box}
      {...drag}
      className={cx(
        "select-none",
        flat
          ? "flex flex-wrap content-center gap-3"
          : "drift *:not-focus-visible:fades fixed inset-x-0 top-0 h-[130lvh] cursor-grab touch-pan-y active:cursor-grabbing",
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
          onFocus={(event) =>
            // The labels stay with the valley, so bring its top back into view.
            event.currentTarget.matches(":focus-visible") && scrollTo({ top: 0 })
          }
          className={cx(
            "rounded-sm px-2.5 py-1 text-center leading-tight whitespace-nowrap transition-colors duration-150",
            !flat &&
              "absolute top-0 left-0 opacity-0 after:absolute after:top-full after:left-[calc(50%+var(--lean,0px))] after:h-(--line) after:w-px after:bg-current after:opacity-40 data-covered:pointer-events-none data-covered:not-focus-visible:*:opacity-0 data-covered:not-focus-visible:after:opacity-0",
            p.id === picked
              ? "bg-solid text-text shadow-lg"
              : "text-text halo data-crossed:shaded hover:bg-surface",
            sparse && p.id !== picked && "max-md:hidden",
          )}
        >
          <span className="num block text-lg font-medium transition-opacity duration-300">
            {p.text}
          </span>
          <span
            className={cx(
              "text-xs transition-opacity duration-300",
              p.id === picked ? "block" : "hidden md:block",
            )}
          >
            {p.name}
          </span>
        </button>
      ))}
    </div>
  );
}
