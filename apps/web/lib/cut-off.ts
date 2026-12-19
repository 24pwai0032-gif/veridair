import { roundUp } from "./format";
import type { Series } from "./queries";

type Points = Pick<Series, "points">;

/**
 * Lone outliers far above everything else, and where to cut the axis so they don't flatten the
 * rest. Null when nothing has to be cut.
 */
export function cutOff(raw: Points | undefined, others: (Points | undefined)[]) {
  const points = raw?.points ?? [];
  const lone = (i: number) =>
    points[i]?.flag === 2 && points[i - 1]?.flag !== 2 && points[i + 1]?.flag !== 2;
  let usual = 0;
  points.forEach((p, i) => !lone(i) && (usual = Math.max(usual, p.value ?? 0)));
  for (const s of others)
    for (const p of s?.points ?? []) usual = Math.max(usual, p.hi ?? p.value ?? 0);
  const top = roundUp(usual * 1.1);
  const tall = points.filter((p, i) => lone(i) && (p.value ?? 0) > top * 1.25);
  return usual > 0 && tall.length ? { top, tall: new Set(tall.map((p) => p.t)) } : null;
}
