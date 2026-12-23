"use client";

import { useQuery } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useEffect, useMemo } from "react";
import { air } from "@/components/sky/air";
import { Age } from "@/components/ui/age";
import { CategoryMark } from "@/components/ui/air";
import { Credits } from "@/components/ui/credits";
import { Icon } from "@/components/ui/icons";
import { LiveBadge } from "@/components/ui/live-badge";
import { Empty, Loaded, Skeleton } from "@/components/ui/primitives";
import { POLLUTANTS } from "@/lib/format";
import { readStatus } from "@/lib/public-status";
import { q } from "@/lib/queries";
import type { Schemas } from "@/lib/api/client";
import { AdvicePanel } from "./advice";

const NetworkMap = dynamic(() => import("@/components/map/network-map"), {
  ssr: false,
  loading: () => <Skeleton className="h-full" />,
});

export function PublicStatus({ slug }: { slug: string }) {
  const status = useQuery(q.publicStatus(slug));
  const standards = useQuery(q.standards());
  // The worst site is known only once the categories are, so the page waits for both.
  const page = {
    data: standards.data && status.data,
    error: status.error ?? standards.error,
    refetch: () => Promise.all([status.refetch(), standards.refetch()]),
  };
  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-5 pt-6 pb-16">
      <Loaded
        query={page}
        skeleton={
          <div className="grid gap-5">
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
  // This page has categories but no values, so the sky follows the category.
  const level = worst ? (categories.get(worst.category!)?.rank ?? 0) : 0;
  useEffect(() => air.set(Math.min(0.1 + level * 0.2, 1)), [level]);
  const points = useMemo(
    () =>
      data.sites.map((s) => {
        const category = s.category ? categories.get(s.category) : undefined;
        return {
          id: s.name,
          name: s.name,
          lat: s.lat,
          lon: s.lon,
          color: category?.color ?? null,
          label: category?.label ?? "no current category",
        };
      }),
    [data.sites, categories],
  );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <div>
        <p className="text-muted flex flex-wrap items-center gap-x-4 gap-y-1">
          {data.workspace}
          {newest && <LiveBadge newest={newest} className="text-sm" />}
        </p>
        <h1 className="mt-1 max-w-[16ch] text-3xl leading-[1.05] font-light md:text-5xl">
          {worst ? (
            <>
              {categories.get(worst.category!)?.label ?? "Checking"}
              <span className="mt-4 flex items-center gap-3 text-lg leading-normal font-normal tracking-normal">
                <CategoryMark category={categories.get(worst.category!)} size={16} />
                at {worst.name}, the worst site now
              </span>
            </>
          ) : (
            "No current readings"
          )}
        </h1>
        {data.data_notice && (
          <p className="bg-surface-2 mt-5 inline-flex items-center gap-2 rounded-full px-3 py-2 text-xs font-medium">
            <Icon name="info" size={14} className="text-info" /> {data.data_notice}
          </p>
        )}
      </div>
      <div className="glass grid overflow-hidden rounded-md lg:grid-cols-[1fr_360px]">
        <div className="h-72 overflow-hidden lg:h-auto lg:min-h-[440px]">
          <NetworkMap points={points} theme="dark" />
        </div>
        <ul className="divide-y border-t lg:border-t-0 lg:border-l">
          {data.sites.map((site) => (
            <li key={site.name} className="px-4 py-3">
              <p className="font-medium">{site.name}</p>
              <p className="mt-0.5 flex items-center gap-2">
                <CategoryMark
                  category={site.category ? categories.get(site.category) : undefined}
                />
                {site.category ? categories.get(site.category)?.label : "No current readings"}
              </p>
              {site.updated_at && site.pollutant && (
                <p className="text-muted mt-0.5 text-xs">
                  {POLLUTANTS[site.pollutant]}, newest reading <Age at={site.updated_at} />
                </p>
              )}
            </li>
          ))}
          {!data.sites.length && (
            <li className="px-4">
              <Empty title="No sites yet" />
            </li>
          )}
        </ul>
      </div>
      {worst?.category && worst.pollutant && (
        <AdvicePanel category={worst.category} pollutant={worst.pollutant} />
      )}
      <div className="grid gap-1 text-xs">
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
  );
}
