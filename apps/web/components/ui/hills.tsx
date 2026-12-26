/** Sky from top to horizon, then three ridges from far to near, for each season. */
const SEASONS = {
  winter: ["#1f333e", "#c08d7a", "#506a78", "#2f4753", "#14242b"],
  spring: ["#2c5557", "#e3c88f", "#6f9583", "#3e695d", "#17332e"],
  summer: ["#6b3125", "#f0a55c", "#a5553b", "#6b3329", "#2c1718"],
  autumn: ["#38293f", "#e58558", "#7b4a54", "#4a2f40", "#1f1722"],
};
const RIDGES = [
  "M0 170 14 160 26 166 44 138 58 150 70 130 84 146 98 118 112 136 126 124 142 146 156 132 172 152 186 140 200 150V280H0Z",
  "M0 205 18 190 34 198 52 172 70 192 92 178 110 196 134 168 152 190 170 180 200 202V280H0Z",
  "M0 240 30 222 56 236 90 212 120 234 150 218 176 236 200 226V280H0Z",
];

/** The valley as layers of cut paper, in the light of the month's season. */
export function Hills({ month, className }: { month: number; className?: string }) {
  const season = (["winter", "spring", "summer", "autumn"] as const)[Math.floor((month % 12) / 3)]!;
  const [high, low, ...ridges] = SEASONS[season];
  return (
    <svg
      viewBox="0 0 200 280"
      preserveAspectRatio="xMidYMax slice"
      className={className}
      style={{ background: `linear-gradient(${high}, ${low} 62%)` }}
      aria-hidden
    >
      <circle cx="138" cy="132" r="17" fill="#fff" opacity="0.75" />
      <circle cx="138" cy="132" r="42" fill="#fff" opacity="0.12" />
      {RIDGES.map((path, i) => (
        <path key={path} d={path} fill={ridges[i]} />
      ))}
    </svg>
  );
}
