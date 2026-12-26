"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/ui/icons";
import { cx } from "@/components/ui/primitives";
import { plural } from "@/lib/format";
import { kmBetween, type Spot } from "@/lib/world/geo";
import {
  bigNear,
  type City,
  countryName,
  findCities,
  inOtherLetters,
  nearestCity,
  type Place,
} from "@/lib/world/places";
import { longEnough, world } from "@/lib/world/queries";

/** The text, once nobody has typed for a moment. */
function useSettled(text: string, ms: number) {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), ms);
    return () => clearTimeout(timer);
  }, [text, ms]);
  return settled;
}

const isCity = (place: Place): place is City => "rank" in place;

/**
 * Finds any town on Earth. Cities come at once, because they are packed with the app, and smaller
 * places a moment later from the place search.
 */
export function PlaceSearch({
  near,
  onPick,
  className,
}: {
  /** Before anything is typed, the list offers big cities around this place. */
  near: Spot;
  onPick: (place: Place) => void;
  className?: string;
}) {
  const id = useId();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [lost, setLost] = useState(false);
  const typed = text.trim();
  const settled = useSettled(typed, 250);
  const towns = useQuery(world.search(settled));
  const sensors = useQuery({ ...world.now(), enabled: open }).data;
  const other = inOtherLetters(typed);
  const names = useQuery({ ...world.names(), enabled: other });

  const cities = useMemo(() => {
    if (typed) return findCities(typed, 6, other ? (names.data ?? []) : undefined);
    return open ? bigNear(near, 6) : [];
  }, [typed, other, names.data, open, near]);
  const more = (settled === typed && towns.data ? towns.data : []).filter(
    (town) =>
      !cities.some(
        (c) => c.id === town.id || ((other || c.name === town.name) && kmBetween(c, town) < 15),
      ),
  );
  const found: Place[] = [...cities, ...more].slice(0, 10);
  const looking =
    (longEnough(typed) && (settled !== typed || towns.isPending)) || (other && names.isPending);

  const choose = (place: Place | undefined) => {
    if (!place) return;
    setText("");
    setOpen(false);
    input.current?.blur(); // on a phone, the keyboard goes away
    onPick(place);
  };
  /** Enter works before the smaller places are there: the first one is then taken when it comes. */
  const enter = async () => {
    if (found[active] || !looking) return choose(found[active]);
    const [all, towns] = await Promise.all([
      other ? client.fetchQuery(world.names()).catch(() => []) : [],
      client.fetchQuery(world.search(typed)).catch(() => []),
    ]);
    if (input.current?.value.trim() === typed) choose(findCities(typed, 1, all)[0] ?? towns[0]);
  };
  const locate = () => {
    setLost(false);
    navigator.geolocation?.getCurrentPosition(
      // It stays in the browser. Only the city nearest to it is asked for.
      ({ coords }) => choose(nearestCity({ lat: coords.latitude, lon: coords.longitude })),
      () => setLost(true),
      { maximumAge: 600_000, timeout: 10_000 },
    );
  };

  return (
    <div
      className={cx("relative", className)}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setOpen(false)}
    >
      <div className="bg-solid/90 focus-within:border-text/50 flex h-12 items-center gap-3 rounded-full border pr-1.5 pl-4 shadow-lg transition-colors">
        <Icon name="search" className="text-muted" />
        <input
          ref={input}
          role="combobox"
          aria-label="Find any city or town"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-activedescendant={open && found[active] ? `${id}-${active}` : undefined}
          autoComplete="off"
          enterKeyHint="search"
          placeholder="Any city or town"
          value={text}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(event) => {
            setText(event.target.value);
            setActive(0);
            setOpen(true);
            setLost(false);
          }}
          onKeyDown={(event) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
            if (step) {
              event.preventDefault();
              if (!open) return setOpen(true);
              setActive((a) => (a + step + found.length) % Math.max(found.length, 1));
            }
            if (event.key === "Enter" && open) void enter();
            if (event.key === "Escape") setOpen(false);
          }}
          className="placeholder:text-muted min-w-0 flex-1 bg-transparent text-base outline-none"
        />
        <button
          type="button"
          aria-label="Use my location"
          title="Use my location"
          onClick={locate}
          className="text-muted hover:bg-surface-2 hover:text-text inline-flex size-9 shrink-0 items-center justify-center rounded-full"
        >
          <Icon name="locate" />
        </button>
      </div>
      {lost && (
        <p role="alert" className="halo mt-2 px-4 text-xs">
          Your browser didn’t share where you are. Type the name of your city instead.
        </p>
      )}
      <div
        hidden={!open}
        className="bg-solid absolute inset-x-0 top-full z-20 mt-2 rounded-md border p-1.5 shadow-2xl"
      >
        {!typed && <p className="text-muted px-3 pt-1.5 pb-1 text-xs">Big cities near by</p>}
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label="Places"
          className="max-h-[min(24rem,48svh)] overflow-y-auto overscroll-contain"
        >
          {found.map((place, i) => {
            const [count] = (isCity(place) && sensors?.cities[place.rank]) || [];
            return (
              <li
                key={place.id}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === active}
                onPointerMove={() => setActive(i)}
                onPointerDown={(event) => event.preventDefault()} // the field keeps the focus
                onClick={() => choose(place)}
                className={cx(
                  "flex cursor-pointer items-baseline gap-2 rounded-sm px-3 py-2",
                  i === active && "bg-surface-2",
                )}
              >
                <span className="truncate">{place.name}</span>
                <span className="text-muted truncate text-xs">
                  {[place.region, countryName(place.country)].filter(Boolean).join(", ")}
                </span>
                {count !== undefined && (
                  <span className="text-muted ml-auto text-xs whitespace-nowrap">
                    {count ? plural(count, "sensor") : "not measured"}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        {typed && !looking && !found.length && (
          <p role="status" className="px-3 py-2">
            No place found for “{typed}”.
          </p>
        )}
        {looking && <p className="text-muted px-3 py-1.5 text-xs">Looking for smaller places…</p>}
        {towns.error && longEnough(typed) && (
          <p className="text-muted px-3 py-1.5 text-xs">
            Only large cities can be found right now. {towns.error.message}
          </p>
        )}
      </div>
    </div>
  );
}
