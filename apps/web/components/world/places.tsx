"use client";

import { useEffect, useRef, type PointerEvent } from "react";
import { cx } from "@/components/ui/primitives";
import { stack, tether } from "@/lib/labels";
import { type Place, scene, useFlat } from "./scene";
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

/** The parts of the page that labels keep off. */
const CLEAR = "[data-clear]:not([data-clear=lines]), [data-clear=lines] > *";
/** A paragraph is as wide as its room, but its lines are often shorter, so those count. */
function boxesOf(part: HTMLElement): Edges[] {
  if (part.dataset.clear !== undefined || part.tagName !== "P")
    return [part.getBoundingClientRect()];
  const text = document.createRange();
  text.selectNodeContents(part);
  return [...text.getClientRects()];
}

/**
 * Moves the labels along with their columns. Labels of neighbouring sites stack up. They keep off
 * the parts of the page with `data-clear`. Such a part can be "round", or the "lines" about the
 * picked site. Those say the same as its label, so that one makes room for them too.
 */
function labeller(parent: HTMLElement) {
  const labels = new Map(
    [...parent.querySelectorAll<HTMLElement>("[data-place]")].map((e) => [e.dataset.place, e]),
  );
  const covered = new Set<HTMLElement>();
  const order: number[] = [];
  const raised = new Map<HTMLElement, number>();
  return (tips: Tip[], still: boolean) => {
    const wide = parent.clientWidth;
    const seen = tips.flatMap((tip) => {
      const label = labels.get(tip.id);
      if (!label) return [];
      const outside = tip.hidden || tip.x < 0 || tip.x > wide;
      label.toggleAttribute("data-outside", outside);
      // Nobody sees it, unless the keyboard is on it. Then it waits at the edge of the picture.
      if (outside && !label.matches(":focus-visible")) return [];
      const [width, height] = [label.offsetWidth, label.offsetHeight];
      const from = (tip.hidden ? tip.x : 0) + width / 2 + 8;
      const x = Math.min(Math.max(tip.x, from), wide - width / 2 - 8);
      const y = outside ? Math.min(Math.max(tip.y, innerHeight * 0.3), innerHeight * 0.6) : tip.y;
      return [{ ...tip, x, y, lean: tip.x - x, label, width, height }];
    });
    const placed = stack(seen, order).map((goal, i) => {
      const one = seen[i]!;
      const wanted = one.y - goal;
      const now = raised.get(one.label);
      const rise = still || now === undefined ? wanted : now + (wanted - now) * 0.15;
      raised.set(one.label, rise);
      return { ...one, low: one.y - rise };
    });
    const parts = [...document.querySelectorAll<HTMLElement>(CLEAR)].flatMap((part) => {
      const { clear } = part.dataset;
      return boxesOf(part).map((box) => ({
        box,
        round: clear === "round",
        line: clear === undefined,
      }));
    });
    const { left, top } = parent.getBoundingClientRect();
    for (const one of placed) {
      const { label, x, lean, low, width, height, stands } = one;
      const edges = {
        left: left + x - width / 2,
        right: left + x + width / 2,
        top: top + low - height,
        bottom: top + low,
      };
      // One that is hidden needs some more room to come back, so that it doesn't flicker.
      const room = covered.has(label) ? 10 : 2;
      const hide = parts.some(
        (part) => (part.line || label.ariaPressed !== "true") && over(edges, part, room),
      );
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
      label.toggleAttribute("data-stands", stands);
    }
  };
}

type Sites = { places: Place[]; picked: string | null; onPick: (id: string) => void };

/** The label of a site. With 3D it moves along with its column. */
function Label({
  place: { id, name, text, label },
  on,
  onPick,
  className,
  named,
}: {
  place: Place;
  on: boolean;
  onPick: (id: string) => void;
  className: string;
  /** Show the name on a small screen too. */
  named: boolean;
}) {
  return (
    <button
      type="button"
      data-place={id}
      aria-pressed={on}
      aria-label={`${name}: ${label}`}
      onClick={() => onPick(id)}
      onFocus={(event) => {
        if (!event.currentTarget.matches(":focus-visible")) return;
        scrollTo({ top: 0 }); // the labels stay with the valley, so bring its top back into view
        scene.drag?.(0); // draws once more, because now the label may need a place
      }}
      className={cx(
        "rounded-sm px-2.5 py-1 text-center leading-tight whitespace-nowrap transition-[color,background-color,opacity] duration-200",
        on ? "bg-solid text-text shadow-lg" : "text-text halo data-crossed:shaded hover:bg-surface",
        className,
      )}
    >
      <span className="num block text-lg font-medium">{text}</span>
      <span className={cx("text-xs", named || on ? "block" : "hidden md:block")}>{name}</span>
    </button>
  );
}

/**
 * The sites where there is no 3D, as a plain row. Put it where the valley would show, because that
 * room is free and so nothing moves when it comes.
 */
export function PlaceRow({ places, picked, onPick, className }: Sites & { className: string }) {
  if (!useFlat()) return null;
  return (
    <div
      className={cx(
        "pointer-events-auto flex [scrollbar-width:none] gap-x-1 max-lg:overflow-x-auto max-lg:py-1 lg:flex-wrap lg:justify-end lg:gap-y-3",
        className,
      )}
    >
      {places.map((p) => (
        <Label
          key={p.id}
          place={p}
          on={p.id === picked}
          onPick={onPick}
          className="shrink-0"
          named
        />
      ))}
    </div>
  );
}

/**
 * The sites of the valley behind the page. They are real buttons, so they work by keyboard. They
 * move with the valley and lie behind everything that scrolls over it. See PlaceRow for the rest.
 */
export function Places({
  places,
  picked,
  onPick,
  sparse,
}: Sites & {
  /** Leave out the other sites on a small screen. */
  sparse?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const flat = useFlat();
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
  if (flat) return null;
  return (
    <div
      ref={box}
      {...drag}
      className="drift *:not-focus-visible:fades fixed inset-x-0 top-0 h-[130lvh] cursor-grab touch-pan-y select-none active:cursor-grabbing"
    >
      {places.map((p) => (
        <Label
          key={p.id}
          place={p}
          on={p.id === picked}
          onPick={onPick}
          named={false}
          className={cx(
            // Nobody sees it before its column stands, but the keyboard can already be on it.
            "not-data-stands:pointer-events-none not-data-stands:opacity-0",
            "absolute top-0 left-0 after:absolute after:top-full after:left-[calc(50%+var(--lean,0px))] after:h-(--line) after:w-px after:bg-current after:opacity-40",
            "data-covered:not-focus-visible:pointer-events-none data-covered:not-focus-visible:opacity-0",
            "data-outside:not-focus-visible:pointer-events-none data-outside:not-focus-visible:opacity-0 data-outside:after:hidden",
            sparse && p.id !== picked && "max-md:hidden",
          )}
        />
      ))}
    </div>
  );
}
