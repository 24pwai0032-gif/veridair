"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import type { Jars } from "@/components/three/jars";
import { View3D } from "@/components/three/view";
import { CategoryNow, SensorState, useStandard } from "@/components/ui/air";
import { number, POLLUTANTS, unitLabel } from "@/lib/format";
import type { Sensor } from "@/lib/queries";
import { useScope } from "@/lib/scope";

const load = () => import("@/components/three/jars").then((m) => m.createJars);
/** What fills a jar: a very dusty day, and an hour of heavy traffic. */
const FULL = { pm25: 90, no2: 60 } as const;
export const MOST = 12;

const pad = () => ({ left: 6, right: 6, top: 22, bottom: 112 });

/** The first sensors of the list as jars that hold the air they measure now. */
export function Shelf({ sensors }: { sensors: Sensor[] }) {
  const { categories } = useStandard();
  const { href } = useScope();
  const router = useRouter();
  const shown = useMemo(() => sensors.slice(0, MOST), [sensors]);
  const view = useMemo((): Jars => {
    const gap = 1.36;
    const places = Math.max(shown.length, 5); // a short shelf would make giants
    const at = (i: number) => (i - (shown.length - 1) / 2) * gap;
    const now = (s: Sensor, pollutant: keyof typeof FULL) =>
      s.pollutant === pollutant && s.online && s.latest
        ? Math.min(Math.max(s.latest.value / FULL[pollutant], 0.02), 1)
        : 0;
    return {
      radius: 0.44,
      jars: shown.map((s, i) => ({
        x: at(i),
        dust: now(s, "pm25"),
        gas: Math.sqrt(now(s, "no2")), // or little gas could hardly be seen
        color: (s.online && s.category && categories.get(s.category)?.color) || null,
        alert: s.drifting,
      })),
      labels: shown.map((_, i) => ({ id: `jar${i}`, at: [at(i), 0, 0] })),
      frame: { half: [(places * gap) / 2 + 0.1, 0.75], turn: 0, pad, horizon: -0.35, far: 1.5 },
    };
  }, [shown, categories]);
  return (
    <div className="-mx-4 [scrollbar-width:none] overflow-x-auto px-4 md:mx-0 md:px-0">
      <View3D
        load={load}
        data={view}
        turns={false}
        className="h-[330px] min-w-[calc(var(--jars)*86px)] lg:h-[390px]"
        style={{ "--jars": shown.length }}
        onPick={(index) => router.push(href(`/sensors/${shown[index]!.id}`))}
        hint={(index) => {
          const s = shown[index]!;
          return (
            <span className="grid gap-1.5">
              <span className="text-sm font-medium">{s.name}</span>
              <CategoryNow sensor={s} />
              <SensorState sensor={s} />
            </span>
          );
        }}
      >
        {shown.map((s, i) => (
          <span key={s.id} data-tip={`jar${i}`}>
            <span className="halo absolute top-9 w-20 -translate-x-1/2 text-center leading-tight xl:w-24">
              <span className="num block text-lg font-light">{number(s.latest?.value)}</span>
              <span className="text-muted block text-[11px]">
                {POLLUTANTS[s.pollutant]}, {unitLabel(s.unit)}
              </span>
              <span className="mt-1 line-clamp-2 text-xs">{s.name}</span>
            </span>
          </span>
        ))}
      </View3D>
    </div>
  );
}
