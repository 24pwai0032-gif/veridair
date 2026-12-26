"use client";

import type { ComponentProps, PointerEvent } from "react";
import { cx } from "./primitives";

const MOST = 5; // degrees

/** Leans a little towards the pointer, like a card held in the hand. See .tilt in globals.css. */
export function Tilt({ className, ...props }: ComponentProps<"div">) {
  const lean = ({
    currentTarget: card,
    clientX,
    clientY,
    pointerType,
  }: PointerEvent<HTMLElement>) => {
    if (pointerType !== "mouse") return;
    const box = card.getBoundingClientRect();
    const [x, y] = [(clientX - box.left) / box.width - 0.5, (clientY - box.top) / box.height - 0.5];
    card.style.setProperty("--ry", `${(x * 2 * MOST).toFixed(2)}deg`);
    card.style.setProperty("--rx", `${(-y * 2 * MOST).toFixed(2)}deg`);
    card.style.setProperty("--lx", `${((x + 0.5) * 100).toFixed(0)}%`);
    card.style.setProperty("--ly", `${((y + 0.5) * 100).toFixed(0)}%`);
  };
  const rest = ({ currentTarget: card }: PointerEvent<HTMLElement>) => {
    card.style.removeProperty("--rx");
    card.style.removeProperty("--ry");
  };
  return (
    <div {...props} onPointerMove={lean} onPointerLeave={rest} className={cx("tilt", className)} />
  );
}
