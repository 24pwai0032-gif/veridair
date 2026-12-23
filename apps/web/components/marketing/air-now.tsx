"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CategoryMark } from "@/components/ui/air";
import { LiveBadge } from "@/components/ui/live-badge";
import { api, unwrap, type Schemas } from "@/lib/api/client";
import { readStatus } from "@/lib/public-status";

type Now = ReturnType<typeof readStatus> & { network: string };

async function look(slug: string): Promise<Now> {
  const [status, standards]: [Schemas["PublicStatusOut"], Schemas["StandardOut"][]] =
    await Promise.all([
      unwrap(api.GET("/v1/public/{slug}/status", { params: { path: { slug } } })),
      unwrap(api.GET("/v1/standards")),
    ]);
  return { network: status.workspace, ...readStatus(status, standards) };
}

/** The air at this moment in the example network, if real sensors measure it. */
export function AirNow({ slug }: { slug: string }) {
  const [now, setNow] = useState<Now | null>(null);
  useEffect(() => {
    let gone = false;
    const update = () =>
      look(slug).then(
        (seen) => !gone && setNow(seen),
        () => undefined, // the page says enough without it
      );
    void update();
    const timer = setInterval(() => void update(), 5 * 60_000);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [slug]);
  const category = now?.worst?.category ? now.categories.get(now.worst.category) : undefined;
  // The line keeps its place, so nothing moves when the answer arrives.
  return (
    <p className="min-h-14 text-base sm:min-h-6">
      {now?.newest && category && (
        <Link
          href={`/status/${slug}`}
          className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 underline-offset-4 hover:underline"
        >
          <LiveBadge newest={now.newest} className="text-sm" />
          <span className="inline-flex items-center gap-2">
            <CategoryMark category={category} />
            {now.network}: {category.label.toLowerCase()} air at {now.worst!.name}
          </span>
        </Link>
      )}
    </p>
  );
}
