"use client";

import { useStandard } from "@/components/ui/air";
import { LiveBadge } from "@/components/ui/live-badge";
import { useLive } from "@/lib/live";

/** Follows new readings for every page, and shows when the newest was taken. */
export function LiveSign({ workspace }: { workspace: string }) {
  const { indexCode } = useStandard();
  const newest = useLive(indexCode, workspace);
  if (newest === null) return null;
  return <LiveBadge newest={newest} className="live-sign text-[11px] leading-none" />;
}
