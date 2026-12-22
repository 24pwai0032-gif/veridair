"use client";

import { useEffect, useRef } from "react";
import type { Theme } from "@/components/shell/theme";
import { loaded, prefersStill, wake } from "@/lib/graphics";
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
    void loaded().then(() => {
      if (end.signal.aborted) return;
      // A canvas can be handed over only once, so it is made here and not by React.
      const canvas = document.createElement("canvas");
      canvas.className = "size-full opacity-0 transition-opacity duration-1000 ease-out";
      box.current?.append(canvas);
      const painter = new Worker(new URL("./painter.ts", import.meta.url), { type: "module" });
      painter.onmessage = ({ data }: MessageEvent<FromPainter>) => {
        canvas.style.opacity = data.drawn ? "1" : "0";
        document.documentElement.toggleAttribute("data-software", data.software);
        wake();
      };
      painter.onerror = () => wake();
      const look = () => ({
        haze: air.get(),
        width: innerWidth,
        height: innerHeight,
        hidden: document.hidden,
      });
      const offscreen = canvas.transferControlToOffscreen();
      painter.postMessage(
        { ...look(), day: latest.current, canvas: offscreen, still: prefersStill() },
        [offscreen],
      );
      send.current = (message) => painter.postMessage(message);
      const update = () => painter.postMessage(look());
      const unsubscribe = air.subscribe(update);
      addEventListener("resize", update, { signal: end.signal });
      document.addEventListener("visibilitychange", update, { signal: end.signal });
      end.signal.addEventListener("abort", () => {
        send.current = null;
        unsubscribe();
        painter.terminate();
        canvas.remove();
      });
    });
    return () => end.abort();
  }, []);

  return <div ref={box} aria-hidden data-theme={theme} className="sky fixed inset-0 -z-10" />;
}
