"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/primitives";
import { loaded } from "@/lib/graphics";

/** Where the search and the globe go: a column for each on a large screen. */
export const SEARCH = "w-full max-w-md self-start lg:col-start-1 lg:row-start-2";
export const GLOBE = "lg:col-start-2 lg:row-span-2 lg:row-start-1";
const waiting = () => (
  <>
    <Skeleton className={`${SEARCH} h-12 rounded-full`} />
    <div className={`${GLOBE} mx-auto aspect-square w-full max-w-md`} />
  </>
);
// The list of cities, the search and the globe come only for those who scroll this far.
const Search = dynamic(() => import("./anywhere-search"), { ssr: false, loading: waiting });

/** A search for any town, and the globe with everybody who measures. */
export function Anywhere() {
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry!.isIntersecting) return;
        watch.disconnect();
        void loaded().then(() => setNear(true));
      },
      { rootMargin: "300px" },
    );
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  return (
    <>
      <span ref={box} aria-hidden className="pointer-events-none absolute inset-0" />
      {near ? <Search /> : waiting()}
    </>
  );
}
