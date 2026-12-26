import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { CategoryMark } from "@/components/ui/air";
import {
  Button,
  cx,
  Failure,
  Panel,
  Segmented,
  Select,
  Skeleton,
} from "@/components/ui/primitives";
import { plural } from "@/lib/format";
import { rough } from "@/lib/world/air";
import { categoryOf } from "@/lib/world/bands";
import { CITIES, type City, countryName, linkTo } from "@/lib/world/places";
import { world } from "@/lib/world/queries";
import type { WorldNow } from "@/lib/world/types";

type Order = "dirty" | "clean" | "silent";
type Row = { city: City; sensors: number; official: number; pm25: number | null };

/** The air model is asked for this many cities at a time. */
const PART = 12;

const COUNTRIES = [...new Set(CITIES.map((city) => city.country))]
  .map((code) => ({ code, name: countryName(code) }))
  .sort((a, b) => a.name.localeCompare(b.name, "en"));

function rowsOf(now: WorldNow | undefined, country: string, order: Order): Row[] {
  if (!now) return [];
  const rows = CITIES.filter((city) => (country ? city.country === country : city.big)).map(
    (city): Row => {
      const [sensors, official, pm25] = now.cities[city.rank] ?? [0, 0, null];
      return { city, sensors, official, pm25 };
    },
  );
  if (order === "silent") return rows.filter((row) => !row.sensors);
  const way = order === "dirty" ? -1 : 1;
  return rows.filter((row) => row.pm25 !== null).sort((a, b) => way * (a.pm25! - b.pm25!));
}

/** The world's cities side by side, and which of them nobody measures. */
export function Cities({
  everywhere,
  here,
  onPick,
  className,
}: {
  everywhere: UseQueryResult<WorldNow>;
  /** The place that the page shows. */
  here: number;
  onPick: (city: City) => void;
  className?: string;
}) {
  const [country, setCountry] = useState("");
  const [order, setOrder] = useState<Order>("dirty");
  const [most, setMost] = useState(PART);
  const now = everywhere.data;
  const counts = useMemo(() => {
    const cities = CITIES.filter((city) => (country ? city.country === country : city.big));
    const all = cities.map((city) => now?.cities[city.rank]);
    const official = all.filter((one) => one?.[1]).length;
    const silent = all.filter((one) => one?.[0] === 0).length;
    return { all: all.length, official, silent, cheap: all.length - official - silent };
  }, [now, country]);
  const rows = useMemo(() => rowsOf(now, country, order), [now, country, order]);
  const shown = rows.slice(0, most);

  const parts = Array.from({ length: Math.ceil(shown.length / PART) }, (_, i) =>
    shown
      .slice(i * PART, (i + 1) * PART)
      .flatMap(({ city, pm25 }) => (pm25 === null ? [city] : [])),
  );
  const estimates = useQueries({
    queries: parts.map((cities) => world.estimates(cities)),
    combine: (answers) =>
      new Map(
        answers.flatMap(({ data }, i) =>
          (data ?? []).map((value, k) => [parts[i]![k]!.id, value] as const),
        ),
      ),
  });

  return (
    <Panel
      title={country ? `Cities in ${countryName(country)}` : "The world’s big cities"}
      className={className}
      flush
    >
      <div className="px-5">
        {now ? (
          <Shares {...counts} country={country} />
        ) : everywhere.error ? (
          <Failure error={everywhere.error} retry={() => void everywhere.refetch()} />
        ) : (
          <Skeleton className="my-2 h-16 max-w-2xl" />
        )}
        <div className="mt-5 mb-3 flex flex-wrap items-center gap-3">
          <div className="w-52">
            <Select
              aria-label="Country"
              value={country}
              onChange={(event) => {
                setCountry(event.target.value);
                setMost(PART);
              }}
            >
              <option value="">All countries</option>
              {COUNTRIES.map(({ code, name }) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </Select>
          </div>
          <Segmented
            label="Which cities first"
            value={order}
            onChange={(next) => {
              setOrder(next);
              setMost(PART);
            }}
            options={[
              { value: "dirty", label: "Dirtiest" },
              { value: "clean", label: "Cleanest" },
              { value: "silent", label: now ? `Not measured (${counts.silent})` : "Not measured" },
            ]}
          />
        </div>
      </div>
      {now && (
        <table className="w-full text-left">
          <thead className="text-muted text-xs">
            <tr className="border-y">
              <th scope="col" className="py-2 pl-5 font-medium">
                City
              </th>
              <th scope="col" className="px-3 py-2 font-medium max-md:hidden">
                Country
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Now, µg/m³
              </th>
              <th scope="col" className="py-2 pr-5 pl-3 font-medium">
                Measured by
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ city, sensors, official, pm25 }) => {
              const value = pm25 ?? estimates.get(city.id) ?? null;
              const category = value === null ? undefined : categoryOf(value);
              return (
                <tr
                  key={city.id}
                  className={cx("border-b last:border-0", city.id === here && "bg-surface-2")}
                >
                  <th scope="row" className="py-2.5 pl-5 font-normal">
                    <a
                      href={linkTo(city)}
                      aria-current={city.id === here ? "page" : undefined}
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey) return; // a new tab
                        event.preventDefault();
                        onPick(city);
                      }}
                      className="text-link underline decoration-current/35 underline-offset-4 hover:decoration-current"
                    >
                      {city.name}
                    </a>
                    <span className="text-muted block text-xs md:hidden">
                      {countryName(city.country)}
                    </span>
                  </th>
                  <td className="text-muted px-3 py-2.5 max-md:hidden">
                    {countryName(city.country)}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="flex items-center gap-2.5">
                      <CategoryMark category={pm25 === null ? undefined : category} />
                      <span>
                        <span className={cx("num", pm25 === null && "text-muted")}>
                          {value === null ? "–" : rough(value)}
                        </span>
                        <span className="sr-only">, {category?.label}</span>
                      </span>
                    </span>
                  </td>
                  <td className="py-2.5 pr-5 pl-3">
                    {official ? (
                      plural(official, "official monitor")
                    ) : sensors ? (
                      plural(sensors, "low-cost sensor")
                    ) : (
                      <span className="text-muted">nobody openly, an estimate</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {!shown.length && (
              <tr>
                <td colSpan={4} className="text-muted px-5 py-6">
                  {order === "silent"
                    ? "Every city in this list has an open live sensor."
                    : "Nobody shares live readings in these cities. Look under “Not measured”."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 pt-3 pb-5">
        <p className="text-muted max-w-[80ch] text-xs">
          The latest readings within 25 km of each city, as they come. Low-cost sensors often read
          too high in dirty air and too low in clean air. Open a city for its corrected number.
        </p>
        {rows.length > most && (
          <Button onClick={() => setMost(most + 2 * PART)}>
            Show more of {rows.length.toLocaleString("en")}
          </Button>
        )}
      </div>
    </Panel>
  );
}

/** How many of the cities anybody measures openly. */
function Shares({
  country,
  all,
  official,
  cheap,
  silent,
}: {
  country: string;
  all: number;
  official: number;
  cheap: number;
  silent: number;
}) {
  const parts = [
    { count: official, name: "have a live official monitor", look: "bg-text" },
    { count: cheap, name: "only low-cost sensors", look: "bg-raw" },
    { count: silent, name: "no open live sensor at all", look: "border border-dashed" },
  ];
  return (
    <div className="max-w-3xl">
      <p>
        {country
          ? `This list has ${plural(all, "city", "cities")} in ${countryName(country)}. Of these, `
          : `In ${all} cities live more than a million people. Of these, `}
        {parts.map(({ count, name }, i) => (
          <span key={name}>
            {i === 2 ? " and " : i ? ", " : ""}
            <b className="font-medium">{count || "none"}</b> {name}
          </span>
        ))}
        .
      </p>
      <div aria-hidden className="mt-3 flex h-3 gap-0.5">
        {parts.map(({ count, name, look }) => (
          <span
            key={name}
            className={cx("border-muted rounded-xs", look)}
            style={{ flexGrow: count, flexBasis: 0 }}
          />
        ))}
      </div>
    </div>
  );
}
