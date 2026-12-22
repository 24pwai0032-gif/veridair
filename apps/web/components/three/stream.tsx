"use client";

import { useEffect, useRef } from "react";
import { graphicsReady } from "@/lib/graphics";

/** Scattered readings pass through the bracket and leave as one line with its range. */
export function Stream({ className }: { className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let gone = false;
    let stop: (() => void) | null = null;
    void (async () => {
      const { createStream } = await import("./stream-scene");
      await graphicsReady();
      if (!gone && box.current) stop = createStream(box.current);
    })();
    return () => {
      gone = true;
      stop?.();
    };
  }, []);
  return <div ref={box} aria-hidden className={className} />;
}
