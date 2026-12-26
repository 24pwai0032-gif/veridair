import type { UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import { CategoryMark } from "@/components/ui/air";
import { Button, cx, Empty, Failure, Panel } from "@/components/ui/primitives";
import { ago, plural } from "@/lib/format";
import { type Judged, rough } from "@/lib/world/air";
import { categoryOf } from "@/lib/world/bands";
import { kmAround } from "@/lib/world/geo";
import type { Place } from "@/lib/world/places";
import type { LiveSensor, PlaceAir, WorldNow } from "@/lib/world/types";
import { distance } from "@/lib/world/words";

/** How many of the sensors that don't count are listed at first. */
const FEW = 3;

/** Who measures here. The ones that count for the number come first. */
export function Sensors({
  place,
  air,
  used,
  everywhere,
  picked,
  clock,
  onPick,
  className,
}: {
  place: Place;
  air: UseQueryResult<PlaceAir>;
  used: Judged["used"];
  everywhere: WorldNow | undefined;
  picked: string | null;
  clock: number;
  onPick: (id: string) => void;
  className?: string;
}) {
  const [all, setAll] = useState<number | null>(null); // the place whose whole list is open
  const title = "Who measures here";
  if (!air.data)
    return (
      <Panel title={title} className={className}>
        <Failure
          error={air.error ?? new Error("The map of sensors can’t be reached right now.")}
          retry={() => void air.refetch()}
        />
      </Panel>
    );
  const { sensors, found } = air.data;
  if (!sensors.length) {
    const nearest = Math.min(
      ...(everywhere?.lights ?? []).map(([lon, lat]) => kmAround(place, { lat, lon })),
    );
    return (
      <Panel title={title} className={className}>
        <Empty title={`No live sensor within 25 km of ${place.name}`}>
          {nearest < Infinity && `The nearest one is ${distance(nearest)} away. `}A low-cost sensor
          that shares its readings on AirGradient’s or Sensor.Community’s open map appears here by
          itself.
        </Empty>
      </Panel>
    );
  }
  const counts = new Set(used.map(({ sensor }) => sensor.id));
  const rest = sensors.filter((sensor) => !counts.has(sensor.id));
  const shown = all === place.id ? rest : rest.slice(0, FEW);
  const list = (some: LiveSensor[]) => (
    <ul>
      {some.map((sensor) => (
        <Item
          key={sensor.id}
          sensor={sensor}
          clock={clock}
          picked={picked === `${sensor.id}`}
          onPick={() => onPick(`${sensor.id}`)}
        />
      ))}
    </ul>
  );
  return (
    <Panel
      title={title}
      action={
        <span className="text-muted text-xs">{plural(found, "live sensor")} within 25 km</span>
      }
      flush
      className={className}
    >
      <div className={cx("pb-4", all === place.id && "max-h-[34rem] overflow-y-auto")}>
        {counts.size > 0 && (
          <>
            <h3 className="px-5 pt-2 pb-1 text-xs font-medium">These count for the number</h3>
            {list(sensors.filter((sensor) => counts.has(sensor.id)))}
          </>
        )}
        {shown.length > 0 && (
          <>
            <h3 className="px-5 pt-3 pb-1 text-xs font-medium">
              {counts.size ? "Others near by" : "Near by, with too few hours of data to count"}
            </h3>
            {list(shown)}
          </>
        )}
        {rest.length > FEW && (
          <Button
            variant="ghost"
            className="mt-2 ml-3"
            onClick={() => setAll(all === place.id ? null : place.id)}
          >
            {all === place.id
              ? "Show fewer"
              : `Show ${found > sensors.length ? `the ${sensors.length} nearest` : `all ${sensors.length}`}`}
          </Button>
        )}
        <p className="text-muted px-5 pt-3 text-xs">
          Latest readings, as the sensors report them and without any correction.
        </p>
      </div>
    </Panel>
  );
}

function Item({
  sensor,
  clock,
  picked,
  onPick,
}: {
  sensor: LiveSensor;
  clock: number;
  picked: boolean;
  onPick: () => void;
}) {
  const category = categoryOf(sensor.latest);
  const about = [
    distance(sensor.km),
    sensor.official ? "official monitor" : null,
    sensor.owner ?? (sensor.network === "SensorCommunity" ? "Sensor.Community" : sensor.network),
    sensor.licence,
    ago(sensor.measured_at, clock),
  ];
  return (
    <li>
      <button
        type="button"
        aria-pressed={picked}
        onClick={onPick}
        className={cx(
          "hover:bg-surface-2 flex w-full items-center gap-3 px-5 py-2 text-left transition-colors",
          picked && "bg-surface-2",
        )}
      >
        <CategoryMark category={category} />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{sensor.name}</span>
          <span className="text-muted block text-xs">{about.filter(Boolean).join(", ")}</span>
        </span>
        <span className="whitespace-nowrap">
          <span className="num">{rough(sensor.latest)}</span>
          <span className="sr-only"> µg/m³, {category.label}</span>
        </span>
      </button>
    </li>
  );
}
