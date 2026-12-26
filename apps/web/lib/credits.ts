const PAGES: Record<string, string> = {
  AirGradient: "https://www.airgradient.com",
  OpenAQ: "https://openaq.org",
  "Sensor.Community": "https://sensor.community",
  "Open-Meteo": "https://open-meteo.com",
  Copernicus: "https://atmosphere.copernicus.eu",
  GeoNames: "https://www.geonames.org",
  "Natural Earth": "https://www.naturalearthdata.com",
  Mapterhorn: "https://mapterhorn.com/attribution",
  "Terrain Tiles": "https://github.com/tilezen/joerd/blob/master/docs/attribution.md",
  OpenFreeMap: "https://openfreemap.org",
  OpenMapTiles: "https://www.openmaptiles.org",
  OpenStreetMap: "https://www.openstreetmap.org/copyright",
};
const NAMES = Object.keys(PAGES).join("|").replaceAll(".", "\\.");
const NAMED = new RegExp(`(${NAMES}|CC BY(?:-[A-Z]{2})* \\d\\.\\d)`);

/** The valley behind the pages is made of open data, which asks for these names. */
export const LAND =
  "Hills: Terrain Tiles, elevation data courtesy of the U.S. Geological Survey and others, " +
  "and © Mapterhorn. Streets: OpenFreeMap © OpenMapTiles, data from OpenStreetMap.";

/** The page about the world shows data of these. */
export const WORLD =
  "Live readings: the open map of AirGradient (CC BY-SA 4.0), with data from OpenAQ, " +
  "Sensor.Community, Atmy and their members. Veridair averages and corrects them. " +
  "Air model: CAMS by Copernicus through Open-Meteo (CC BY 4.0), corrected. " +
  "Places: GeoNames (CC BY 4.0). Globe: Natural Earth and Mapterhorn.";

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
