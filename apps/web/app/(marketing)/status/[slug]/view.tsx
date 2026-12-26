"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Age } from "@/components/ui/age";
import { CategoryMark } from "@/components/ui/air";
import { Credits } from "@/components/ui/credits";
import { Icon } from "@/components/ui/icons";
import { LiveBadge } from "@/components/ui/live-badge";
import { Empty, Failure, Loaded, Skeleton } from "@/components/ui/primitives";
import { PlaceRow, Places } from "@/components/world/places";
import { scene } from "@/components/world/scene";
import { useBareValley } from "@/components/world/use-places";
import { POLLUTANTS } from "@/lib/format";
import { readStatus } from "@/lib/public-status";
import { q } from "@/lib/queries";
import type { Schemas } from "@/lib/api/client";
import { AdvicePanel } from "./advice";

export function PublicStatus({ slug }: { slug: string }) {
  const status = useQuery(q.publicStatus(slug));
  const standards = useQuery(q.standards());
  // The worst site is known only once the categories are, so the page waits for both.
  const page = {
    data: standards.data && status.data,
    error: status.error ?? standards.error,
    refetch: () => Promise.all([status.refetch(), standards.refetch()]),
  };
  useBareValley(!page.data && Boolean(page.error));
  if (page.error && !page.data)
    return (
      <main className="mx-auto w-full max-w-7xl flex-1 px-5 pt-10">
        <Failure error={page.error} retry={() => void page.refetch()} />
      </main>
    );
  return (
    <main className="flex-1 pb-16">
      <Loaded
        query={page}
        skeleton={
          <div className="mx-auto grid min-h-lvh max-w-7xl content-start gap-5 px-5 pt-10">
            <Skeleton className="h-72 max-w-2xl" />
            <Skeleton className="h-[440px]" />
          </div>
        }
      >
        {(data) => <Status data={data} />}
      </Loaded>
    </main>
  );
}

function Status({ data }: { data: Schemas["PublicStatusOut"] }) {
  const standards = useQuery(q.standards());
  const { standard, categories, worst, newest } = useMemo(
    () => readStatus(data, standards.data ?? []),
    [data, standards.data],
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const shown = data.sites.find((s) => s.name === chosen) ?? worst;
  const category = shown?.category ? categories.get(shown.category) : undefined;
  const places = useMemo(
    () =>
      data.sites.map((s) => {
        const look = s.category ? categories.get(s.category) : undefined;
        return {
          id: s.name,
          name: s.name,
          lat: s.lat,
          lon: s.lon,
          // This page has categories but no values, so every site gets a lantern of the same height.
          value: null,
          tall: look ? 0.55 : 0.12,
          text: look?.label ?? "Unknown",
          color: look?.color ?? null,
          alert: false,
          label: look?.label ?? "no current category",
        };
      }),
    [data.sites, categories],
  );
  // The haze follows the category too, for the same reason.
  const level = category?.rank ?? 0;
  const picked = shown?.name ?? null;
  const labels = { places, picked, onPick: setChosen };
  useEffect(() => scene.set({ places }), [places]);
  useEffect(() => scene.set({ picked, dust: 8 + level * 15 }), [picked, level]);

  return (
    <>
      <section className="relative">
        <Places {...labels} />
        <div className="pointer-events-none relative z-1 mx-auto min-h-[max(34rem,calc(100svh-15rem))] max-w-7xl px-5 pt-8 lg:pt-14">
          <div data-clear="lines" className="*:w-fit">
            <p className="halo flex flex-wrap items-center gap-x-4 gap-y-1">
              {data.workspace}
              {newest && <LiveBadge newest={newest} className="text-sm" />}
            </p>
            <h1 className="halo mt-2 max-w-[11ch] text-3xl leading-[1.05] font-light md:text-5xl">
              {shown ? (category?.label ?? "Checking") : "No current readings"}
            </h1>
            {shown && (
              <p className="halo mt-4 grid gap-1">
                <span className="flex items-center gap-3 text-lg">
                  <CategoryMark category={category} size={16} />
                  <span>
                    at {shown.name}
                    {shown === worst && ", the worst site now"}
                  </span>
                </span>
                {shown.updated_at && shown.pollutant && (
                  <span>
                    {POLLUTANTS[shown.pollutant]}, newest reading <Age at={shown.updated_at} />
                  </span>
                )}
              </p>
            )}
            {data.data_notice && (
              <div className="glass-blur mt-6 flex items-center gap-2 rounded-full px-3 py-2 text-xs font-medium">
                <Icon name="info" size={14} className="text-info" /> {data.data_notice}
              </div>
            )}
          </div>
          <PlaceRow
            {...labels}
            className="max-lg:-mx-5 max-lg:mt-10 max-lg:px-5 lg:absolute lg:top-14 lg:right-5 lg:max-w-1/2"
          />
        </div>
      </section>
      <div className="relative z-1 mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)] items-start gap-5 px-5 lg:grid-cols-12">
        {shown?.category && shown.pollutant && (
          <div className="lg:col-span-7">
            <AdvicePanel category={shown.category} pollutant={shown.pollutant} />
          </div>
        )}
        <ul className="glass divide-y rounded-md lg:col-span-5">
          {data.sites.map((site) => (
            <li key={site.name} className="flex items-center justify-between gap-4 px-5 py-3.5">
              <span className="min-w-0">
                <span className="block font-medium">{site.name}</span>
                {site.updated_at && site.pollutant && (
                  <span className="text-muted block text-xs">
                    {POLLUTANTS[site.pollutant]}, newest reading <Age at={site.updated_at} />
                  </span>
                )}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <CategoryMark
                  category={site.category ? categories.get(site.category) : undefined}
                />
                {site.category ? categories.get(site.category)?.label : "No current readings"}
              </span>
            </li>
          ))}
          {!data.sites.length && (
            <li className="px-5">
              <Empty title="No sites yet" />
            </li>
          )}
        </ul>
        <div className="grid gap-1 text-xs lg:col-span-12">
          <p>
            Categories follow the{" "}
            {standard && (
              <a href={standard.source_url} className="underline underline-offset-2">
                {standard.name}
              </a>
            )}
            .
          </p>
          <Credits sites={data.sites} />
        </div>
      </div>
    </>
  );
}
