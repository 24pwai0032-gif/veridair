"use client";

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useTheme } from "@/components/shell/theme";
import { cx } from "@/components/ui/primitives";
import { graphicsReady } from "@/lib/graphics";
import type { Create, Look, Made, Tip } from "./display";

/** Moves the labels of a 3D view along with what they name. */
function follow(parent: HTMLElement) {
  const labels = new Map<string, HTMLElement>();
  return (tips: Tip[]) => {
    for (const { id, x, y, hidden } of tips) {
      let label = labels.get(id);
      if (!label?.isConnected) {
        label = parent.querySelector<HTMLElement>(`[data-tip="${id}"]`) ?? undefined;
        if (!label) continue;
        labels.set(id, label);
      }
      label.style.translate = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
      label.style.opacity = hidden ? "0" : "1";
    }
  };
}

/** Stands where a 3D view or a map can't be drawn. */
export const Missing = ({ what = "3D" }: { what?: string }) => (
  <p className="halo max-w-72 px-4 text-center text-sm">
    {what} can’t be shown here. The rest of the page says the same.
  </p>
);

/**
 * A 3D view of data that the page also shows as text. Its labels are ordinary elements with a
 * `data-tip`, which follow the anchor of that name. It turns by dragging.
 */
export function View3D<T>({
  load,
  data,
  className,
  children,
  hint,
  onPick,
  onDrawn,
  turns = true,
  style,
}: {
  load: () => Promise<Create<T>>;
  data: T;
  className: string;
  children?: ReactNode;
  /** What to say about the thing under the pointer, given its place in the data. */
  hint?: (index: number) => ReactNode;
  onPick?: (index: number) => void;
  /** Called once it can be seen. */
  onDrawn?: () => void;
  /** Whether it turns by dragging. */
  turns?: boolean;
  style?: Record<`--${string}`, string | number>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const made = useRef<Made<T> | null>(null);
  const latest = useRef(data);
  const loader = useRef(load);
  const drawn = useRef(onDrawn);
  const held = useRef<{ x: number; y: number } | null>(null);
  const turned = useRef(false);
  const [flat, setFlat] = useState(false);
  const [over, setOver] = useState<number | null>(null);
  const theme = useTheme();

  const look = (): Look => {
    const css = getComputedStyle(box.current!);
    const read = (name: string) => css.getPropertyValue(name).trim();
    return {
      day: theme === "light",
      calm: read("--chart-calibrated"),
      alarm: read("--danger"),
      truth: read("--chart-reference"),
      line: read("--muted"),
    };
  };
  const show = useRef(() => {});
  useEffect(() => {
    latest.current = data;
    show.current = () => made.current?.show(latest.current, look());
    show.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the look follows the theme
  }, [data, theme]);

  useEffect(() => {
    let gone = false;
    const parent = box.current!;
    void Promise.all([loader.current(), graphicsReady()])
      .then(([create]) => {
        if (gone) return;
        made.current = create(parent.firstElementChild as HTMLElement, {
          onTips: follow(parent),
          onDrawn: () => {
            parent.dataset.drawn = "";
            drawn.current?.();
          },
        });
        if (made.current) show.current();
        else setFlat(true);
      })
      .catch(() => !gone && setFlat(true));
    return () => {
      gone = true;
      made.current?.dispose();
      made.current = null;
    };
  }, []);

  const point = (event: PointerEvent<HTMLElement>) => {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    const [x, y] = [event.clientX - left, event.clientY - top];
    if (turns && held.current && event.buttons) {
      const [across, down] = [event.clientX - held.current.x, event.clientY - held.current.y];
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
        if (Math.hypot(across, down) < 5) return; // still a click
        event.currentTarget.setPointerCapture(event.pointerId);
        turned.current = true;
      }
      held.current = { x: event.clientX, y: event.clientY };
      setOver(null);
      made.current?.light?.(null);
      return made.current?.drag(across, down);
    }
    const index = made.current?.pick?.(x, y) ?? null;
    if (index !== over) setOver(index);
    made.current?.light?.(index);
    const tip = event.currentTarget.querySelector<HTMLElement>("[data-hint]");
    if (tip) {
      const half = tip.offsetWidth / 2 + 8;
      const inside = Math.min(Math.max(x, half), event.currentTarget.clientWidth - half);
      tip.style.translate = `calc(${inside}px - 50%) calc(${y}px - 100% - 14px)`;
    }
  };
  const leave = () => {
    held.current = null;
    setOver(null);
    made.current?.light?.(null);
  };
  // It keeps its room, so nothing around it moves.
  if (flat)
    return (
      <div
        style={style}
        className={cx(className, "grid min-w-0! place-content-center opacity-100!")}
      >
        <Missing />
      </div>
    );
  return (
    <div
      ref={box}
      style={style}
      aria-hidden
      onPointerDown={(event) => {
        held.current = { x: event.clientX, y: event.clientY };
        turned.current = false;
        point(event);
      }}
      onClick={() => over !== null && !turned.current && onPick?.(over)}
      onPointerMove={point}
      onPointerUp={() => (held.current = null)}
      onPointerLeave={leave}
      onPointerCancel={leave}
      className={cx(
        "@container relative select-none",
        turns && "touch-pan-y active:cursor-grabbing",
        onPick && over !== null ? "cursor-pointer" : turns && "cursor-grab",
        "**:data-tip:pointer-events-none **:data-tip:absolute **:data-tip:top-0 **:data-tip:left-0 **:data-tip:opacity-0",
        className,
      )}
    >
      <div className="absolute inset-0" />
      {children}
      {hint && (
        <div
          data-hint
          className={cx(
            "bg-solid pointer-events-none absolute top-0 left-0 z-10 w-max max-w-64 rounded-sm border px-3 py-2 text-xs shadow-lg",
            over === null && "invisible",
          )}
        >
          {over !== null && hint(over)}
        </div>
      )}
    </div>
  );
}
