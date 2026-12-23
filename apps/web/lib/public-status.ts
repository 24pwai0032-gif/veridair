import type { Schemas } from "./api/client";

type Status = Schemas["PublicStatusOut"];
type Category = Schemas["StandardOut"]["categories"][number];

/** The categories of the page's standard, best first, the worst site and the newest reading. */
export function readStatus(status: Status, standards: Schemas["StandardOut"][]) {
  const standard = standards.find((s) => s.code === status.standard);
  const categories = new Map<string, Category & { rank: number }>(
    standard?.categories.map((c, rank) => [c.code, { ...c, rank }]),
  );
  const worst = status.sites.find((s) => s.name === status.worst);
  const times = status.sites.flatMap((s) => (s.updated_at ? [Date.parse(s.updated_at)] : []));
  const newest = status.live && times.length ? Math.max(...times) : null;
  return { standard, categories, worst, newest };
}
