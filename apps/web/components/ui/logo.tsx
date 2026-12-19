/** A reading inside its uncertainty bracket: what Veridair adds to a sensor. */
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className="shrink-0"
    >
      <path
        d="M8 3H4v18h4M16 3h4v18h-4"
        stroke="var(--muted)"
        strokeWidth="1.8"
        strokeLinecap="square"
      />
      <path d="M8 12h8" stroke="var(--link)" strokeWidth="1.8" />
      <circle cx="12" cy="12" r="3" fill="var(--link)" />
    </svg>
  );
}
