"use client";

import { type Ref, useEffect, useImperativeHandle, useRef } from "react";
import { scene } from "@/components/world/scene";
import { loaded, prefersStill, quiet, wake } from "@/lib/graphics";
import type { FromPainter, ToPainter } from "./painter";
import { SKY } from "./shader";

export type SkyHandle = {
  look: (look: { haze: number; day: number; rest: boolean }) => void;
  /** Puts the horizon at this share of the window's height, and the evening sun beside the middle. */
  place: (horizon: number, sun: number, glide?: boolean) => void;
};

/** The sky behind the valley. Its dust follows the measured air. */
export function Sky({ ref }: { ref: Ref<SkyHandle> }) {
  const box = useRef<HTMLDivElement>(null);
  const send = useRef<((message: ToPainter) => void) | null>(null);
  const latest = useRef({ haze: 0.12, day: 0, rest: true, sun: 0 });

  useImperativeHandle(ref, () => {
    const tell = (part: Partial<typeof latest.current>) => {
      const now = latest.current;
      const news = Object.entries(part).filter(([k, v]) => now[k as keyof typeof now] !== v);
      if (!news.length) return;
      Object.assign(now, part);
      send.current?.(Object.fromEntries(news));
    };
    return {
      look: tell,
      place(horizon, sun, glide) {
        const { style } = box.current!;
        style.transition = glide ? "transform 1.2s ease" : "";
        // A phone's window grows when its address bar goes away, but the valley and the sky don't.
        style.transform = `translateY(${((horizon - SKY.horizon) * 100).toFixed(2)}lvh)`;
        // The sky is drawn 20 times a second, so smaller steps than this can't be seen.
        if (Math.abs(sun - latest.current.sun) > 0.002) tell({ sun });
      },
    };
  }, []);

  useEffect(() => {
    const known = (software: boolean) => {
      document.documentElement.toggleAttribute("data-software", software);
      scene.set({ software });
      wake();
    };
    // Without a worker to draw in, the plain gradient behind the canvas stays.
    if (!(
      "OffscreenCanvas" in window && "transferControlToOffscreen" in HTMLCanvasElement.prototype
    ))
      return known(false);
    const end = new AbortController();
    const look = () => ({
      ...latest.current,
      width: innerWidth,
      height: innerHeight,
      rest: latest.current.rest || document.hidden,
    });
    const update = () => send.current?.(look());
    addEventListener("resize", update, { signal: end.signal });
    document.addEventListener("visibilitychange", update, { signal: end.signal });

    let stop = () => {};
    let wait = 1000;
    const begin = () => {
      if (end.signal.aborted) return;
      // A canvas can be handed over only once, so it is made here and not by React.
      const canvas = document.createElement("canvas");
      canvas.className = "size-full opacity-0 transition-opacity duration-1000 ease-out";
      box.current?.append(canvas);
      let software = false;
      const painter = new Worker(new URL("./painter.ts", import.meta.url), { type: "module" });
      stop = () => {
        send.current = null;
        painter.terminate();
        canvas.remove();
      };
      painter.onmessage = ({ data }: MessageEvent<FromPainter>) => {
        software = data.software;
        known(software);
        if (data.sky === "drawn") Object.assign(canvas.style, { opacity: "1", visibility: "" });
        if (data.sky !== "lost") return;
        // The graphics driver restarted, which laptops often do when they wake up. Asking for the
        // same canvas back can crash the page, so start again, less eagerly each time.
        stop();
        setTimeout(begin, wait);
        wait *= 4;
      };
      painter.onerror = () => known(false);
      const offscreen = canvas.transferControlToOffscreen();
      painter.postMessage({ ...look(), canvas: offscreen, still: prefersStill() }, [offscreen]);
      send.current = (message) => {
        if (!software) return painter.postMessage(message);
        // Text of the new theme is hard to read on the old sky, so the plain one shows until then.
        if ("day" in message) canvas.style.visibility = "hidden";
        void quiet().then(() => painter.postMessage(message));
      };
    };
    void loaded().then(begin);
    return () => {
      end.abort();
      stop();
    };
  }, []);

  return (
    <div
      ref={box}
      className="absolute inset-x-0 top-0"
      style={{ height: `${SKY.tall * 100}lvh` }}
    />
  );
}
