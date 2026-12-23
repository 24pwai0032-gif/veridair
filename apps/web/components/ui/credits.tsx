import { eachOnce, withLinks } from "@/lib/credits";

type Owned = { attribution?: string | null; license?: string | null };

const Linked = ({ text }: { text: string }) =>
  withLinks(text).map((part, i) =>
    part.page ? (
      <a
        key={i}
        href={part.page}
        target="_blank"
        rel="noreferrer"
        className="hover:text-text underline underline-offset-2"
      >
        {part.text}
      </a>
    ) : (
      part.text
    ),
  );

/** Who measured the data, on what terms, and what was changed. Open licences ask for all three. */
export function Credits({ sites, className }: { sites: Owned[]; className?: string }) {
  const owners = eachOnce(sites.map((s) => s.attribution));
  const licences = eachOnce(sites.map((s) => s.license));
  if (!owners.length) return null;
  return (
    <p className={className}>
      Data provided by <Linked text={owners.join("; ")} />.{" "}
      {licences.length > 0 && (
        <>
          Licence: <Linked text={licences.join("; ")} />.{" "}
        </>
      )}
      Veridair marks faults, fills short gaps and corrects calibrated sensors.
    </p>
  );
}
