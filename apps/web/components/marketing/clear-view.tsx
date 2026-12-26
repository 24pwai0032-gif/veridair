"use client";

import { useEffect, useRef } from "react";
import { scene } from "@/components/world/scene";
import demo from "@/lib/demo-week.json";
import { number } from "@/lib/format";

const last = demo.points.at(-1)!;
const [raw, , value, low, high] = last as number[];

/**
 * The logo's brackets as a window over the hazy valley: inside it the air is clean, as calibration
 * does to a sensor. It follows the mouse, and its lower edge is the range of one corrected reading.
 */
export function ClearView({ className }: { className: string }) {
  const slot = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const [home, box] = [slot.current!, frame.current!];
    const end = new AbortController();
    let mouse: { x: number; y: number } | null = null;
    const aim = () => {
      const wide = matchMedia("(min-width: 1024px)").matches;
      const { left, top, width, height } = home.getBoundingClientRect();
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      const clear = Math.max(1 - scrollY / (innerHeight * (wide ? 0.4 : 0.15)), 0); // closes
      const rest = { x: left + width / 2, y: top + scrollY + height / 2 };
      const { x, y } = (wide && mouse) || rest;
      const high = box.parentElement!.offsetHeight / 1.3; // of the window without an address bar
      scene.focus({
        x: Math.min(Math.max(x, width / 2), innerWidth - width / 2) / innerWidth,
        y: Math.min(Math.max(y, height / 2), innerHeight * 0.86 - height / 2) / high,
        width,
        height,
        clear,
      });
      box.parentElement!.style.opacity = String(clear);
    };
    // The valley moves the frame, so that both are always at the same place.
    scene.onLens = (x, y) => {
      box.style.transform = `translate(${x}px, ${y}px)`;
      box.style.opacity = "1";
    };
    scene.set({ dust: 110, picked: null }); // an example, as the readings around it are
    aim();
    const options = { signal: end.signal, passive: true };
    addEventListener("resize", aim, options);
    addEventListener("scroll", aim, options);
    addEventListener(
      "pointermove",
      ({ clientX: x, clientY: y, pointerType }) => {
        if (pointerType !== "mouse") return;
        mouse = { x, y };
        aim();
      },
      options,
    );
    const leave = () => {
      mouse = null;
      aim();
    };
    document.documentElement.addEventListener("pointerleave", leave, options);
    return () => {
      end.abort();
      scene.onLens = null;
      scene.focus(null);
    };
  }, []);
  return (
    <div ref={slot} className={className}>
      <div className="drift pointer-events-none fixed inset-x-0 top-0 h-[130lvh]">
        <div
          ref={frame}
          className="absolute top-0 left-0 opacity-0 transition-opacity duration-1000"
        >
          <svg
            aria-hidden
            className="absolute inset-0 size-full overflow-visible drop-shadow-[0_0_10px_rgb(255_255_255/0.5)]"
            fill="none"
            stroke="#fff"
            strokeWidth="2.5"
            strokeLinecap="square"
          >
            {["0", "100%"].map((x, i) => (
              <svg key={x} x={x} overflow="visible">
                <line y2="100%" />
                <path d={i ? "M-22 0H0" : "M22 0H0"} />
                <line x1={i ? -22 : 22} y1="100%" y2="100%" />
              </svg>
            ))}
          </svg>
          <p className="absolute inset-x-0 top-full pt-4 text-sm">
            <span aria-hidden className="absolute inset-x-0 -top-px h-px bg-white/60" />
            <span
              aria-hidden
              className="absolute size-3 -translate-1/2 rounded-full bg-white shadow-[0_0_0_5px_rgb(255_255_255/0.25),0_0_24px_6px_rgb(255_255_255/0.5)]"
              style={{ left: `${((value! - low!) / (high! - low!)) * 100}%`, top: 0 }}
            />
            <span className="halo grid grid-cols-[1fr_auto_1fr] items-start gap-3">
              <span className="num">{number(low)}</span>
              <span className="text-center">
                <span className="num block text-3xl leading-none font-light">
                  {number(value)} <span className="text-base font-normal">µg/m³</span>
                </span>
                <span className="mt-1.5 block">once calibrated. Raw: {number(raw)}.</span>
              </span>
              <span className="num text-right">{number(high)}</span>
            </span>
          </p>
        </div>
      </div>
    </div>
  );
}
