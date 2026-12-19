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
