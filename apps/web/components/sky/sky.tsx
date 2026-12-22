"use client";

import { useEffect, useRef } from "react";
import type { Theme } from "@/components/shell/theme";
import { loaded, prefersStill, quiet, wake } from "@/lib/graphics";
import { air } from "./air";
import type { FromPainter, ToPainter } from "./painter";

/** The sky behind every page. Its dust follows the measured air (see air.ts). */
export function Sky({ theme }: { theme: Theme }) {
  const box = useRef<HTMLDivElement>(null);
  const send = useRef<((message: ToPainter) => void) | null>(null);
  const day = theme === "light" ? 1 : 0;
  const latest = useRef(day);
  useEffect(() => {
    latest.current = day;
    send.current?.({ day });
  }, [day]);

  useEffect(() => {
    // Without a worker to draw in, the plain gradient behind the canvas stays.
    if (!(
      "OffscreenCanvas" in window && "transferControlToOffscreen" in HTMLCanvasElement.prototype
    ))
      return wake();
    const end = new AbortController();
    const look = () => ({
      haze: air.get(),
      width: innerWidth,
      height: innerHeight,
      hidden: document.hidden,
    });
    const update = () => send.current?.(look());
    const unsubscribe = air.subscribe(update);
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
        wake();
        software = data.software;
        document.documentElement.toggleAttribute("data-software", software);
        if (data.sky === "drawn") Object.assign(canvas.style, { opacity: "1", visibility: "" });
        if (data.sky !== "lost") return;
        // The graphics driver restarted, which laptops often do when they wake up. Asking for the
        // same canvas back can crash the page, so start again, less eagerly each time.
        stop();
        setTimeout(begin, wait);
        wait *= 4;
      };
      painter.onerror = () => wake();
      const offscreen = canvas.transferControlToOffscreen();
      painter.postMessage(
        { ...look(), day: latest.current, canvas: offscreen, still: prefersStill() },
        [offscreen],
      );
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
      unsubscribe();
      stop();
    };
  }, []);

  return <div ref={box} aria-hidden data-theme={theme} className="sky fixed inset-0 -z-10" />;
}
