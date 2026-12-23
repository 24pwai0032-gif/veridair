const PAGES: Record<string, string> = {
  AirGradient: "https://www.airgradient.com",
  OpenAQ: "https://openaq.org",
};
const NAMED = /(AirGradient|OpenAQ|CC BY(?:-[A-Z]{2})* \d\.\d)/;

/** Single credits or licences. A site has several when its readings have more than one owner. */
export const eachOnce = (texts: (string | null | undefined)[]) => [
  ...new Set(texts.flatMap((text) => text?.split("; ") ?? [])),
];

/** The page of a source, or of a Creative Commons licence, whose address follows from its name. */
function pageOf(name: string): string | undefined {
  const [, terms, version] = /^CC (BY[-A-Z]*) (\d\.\d)$/.exec(name) ?? [];
  if (terms) return `https://creativecommons.org/licenses/${terms.toLowerCase()}/${version}/`;
  return PAGES[name];
}

/** A credit in pieces, where the names that have a page carry its address. */
export const withLinks = (text: string) =>
  text
    .split(NAMED)
    .filter(Boolean)
    .map((part) => ({ text: part, page: pageOf(part) }));
