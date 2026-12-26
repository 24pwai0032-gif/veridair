"use client";

import { useMemo } from "react";
import { View3D } from "@/components/three/view";
import { CategoryMark } from "@/components/ui/air";
import { cx } from "@/components/ui/primitives";
import { useFlat } from "@/components/world/scene";
import { plural } from "@/lib/format";
import { rough } from "@/lib/world/air";
import { categoryOf } from "@/lib/world/bands";
import { CITIES, countryName, type Place } from "@/lib/world/places";
import type { WorldNow } from "@/lib/world/types";

const load = () => import("./globe").then(({ loadGlobe }) => loadGlobe());

/** The Earth with a light for every place that is measured. The search and the table say the same. */
export function GlobeView({
  place,
  now,
  onPick,
  beside = false,
  className,
}: {
  place: Place;
  now: WorldNow | undefined;
  onPick: (place: Place) => void;
  /** On a large screen the legend goes to the left of the globe, and not below it. */
  beside?: boolean;
  className?: string;
}) {
  const flat = useFlat();
  const cities = useMemo(
    () =>
      CITIES.map((city) => ({
        lat: city.lat,
        lon: city.lon,
        silent: city.big && now?.cities[city.rank]?.[0] === 0,
      })),
    [now],
  );
  const data = useMemo(
    () => ({ lights: now?.lights ?? null, cities, place }),
    [now, cities, place],
  );
  return (
    <div className={cx("relative mx-auto grid w-full max-w-md justify-items-center", className)}>
      {/* The globe itself takes four fifths of its picture. No other label lies over it. */}
      <span
        data-clear="round"
        className="pointer-events-none absolute top-0 left-[10%] mt-[10%] aspect-square w-4/5"
      />
      <View3D
        load={load}
        data={data}
        className="aspect-square w-full opacity-0 transition-opacity duration-1000 data-drawn:opacity-100"
        onPick={(index) => onPick(CITIES[index]!)}
        hint={(index) => <Hint index={index} now={now} />}
      >
        <span data-tip="place">
          <span className="halo block -translate-x-1/2 -translate-y-[calc(100%+0.9rem)] text-sm font-medium whitespace-nowrap">
            {place.name}
          </span>
        </span>
      </View3D>
      <p
        data-clear
        className={cx(
          "halo -mt-3 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs",
          beside &&
            "lg:absolute lg:top-6 lg:right-full lg:mt-0 lg:w-44 lg:justify-end lg:text-right",
          flat && "invisible",
        )}
      >
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-full bg-[#00E400]" />
          {now ? plural(now.sensors, "live sensor") : "Live sensors"}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 shrink-0 rounded-full border border-current" />
          Big city, not measured openly
        </span>
      </p>
    </div>
  );
}

function Hint({ index, now }: { index: number; now: WorldNow | undefined }) {
  const city = CITIES[index]!;
  const [sensors, official, pm25] = now?.cities[index] ?? [];
  return (
    <span className="grid gap-0.5">
      <span className="text-sm font-medium">
        {city.name}, {countryName(city.country)}
      </span>
      {pm25 != null && (
        <span className="flex items-center gap-1.5">
          <CategoryMark category={categoryOf(pm25)} size={10} /> {rough(pm25)} µg/m³ in the latest
          readings
        </span>
      )}
      {sensors !== undefined && (
        <span className="text-muted">
          {official
            ? plural(official, "official monitor")
            : sensors
              ? plural(sensors, "low-cost sensor")
              : "No open live sensor"}
        </span>
      )}
    </span>
  );
}
