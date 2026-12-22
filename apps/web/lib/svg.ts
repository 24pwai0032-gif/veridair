/** SVG path data for a line that breaks wherever a value is missing. */
export function linePath(
  values: (number | null | undefined)[],
  x: (index: number) => number,
  y: (value: number) => number,
): string {
  return values
    .map((v, i) => {
      if (v == null) return "";
      const start = i === 0 || values[i - 1] == null;
      return `${start ? "M" : "L"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    })
    .join("");
}

/** A soft line through every point. It never rises above or dips below its neighbours. */
export function smoothPath(points: [number, number][]): string {
  return points
    .map(([x, y], i) => {
      if (i === 0) return `M${x.toFixed(1)} ${y.toFixed(1)}`;
      const [px, py] = points[i - 1]!;
      const mid = ((px + x) / 2).toFixed(1);
      return `C${mid} ${py.toFixed(1)} ${mid} ${y.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join("");
}
