"use client";

import { useEffect, useMemo } from "react";
import { useSites, useStandard } from "@/components/ui/air";
import { number } from "@/lib/format";
import type { Sensor } from "@/lib/queries";
import { type Place, scene, tallOf } from "./scene";

/** The valley waits for the sites. When they can't be loaded, it appears without them. */
export function useBareValley(failed: boolean) {
  useEffect(() => {
    if (failed) scene.set({ places: [] });
  }, [failed]);
}

/** The network's sites as columns: the PM2.5 average, in the colour of the worst category. */
export function usePlaces(sensors: Sensor[]): Place[] {
  const sites = useSites(sensors);
  const { categories } = useStandard();
  return useMemo(() => {
    const valueOf = (s?: Sensor) =>
      s?.pollutant === "pm25" && s.category_value != null
        ? Number(s.category_value.toFixed(1))
        : null;
    const highest = Math.max(0, ...sites.map((s) => valueOf(s.worst) ?? 0));
    return sites.map(({ site, worst, drifting }) => {
      const look = worst?.category ? categories.get(worst.category) : undefined;
      const value = valueOf(worst);
      return {
        id: site.id,
        name: site.name,
        lat: site.lat,
        lon: site.lon,
        value,
        text: number(value),
        tall: tallOf(value, highest),
        color: look?.color ?? null,
        alert: drifting,
        label: `${look?.label ?? "no current category"}${drifting ? ", a sensor is drifting" : ""}`,
      };
    });
  }, [sites, categories]);
}
