export type Spot = { lat: number; lon: number };

export const KM_LAT = 110.9;
export const kmLon = (lat: number) => 111.32 * Math.cos((lat * Math.PI) / 180);

/** Good to a few metres within a city, and to about a tenth across a country. */
export const kmBetween = (a: Spot, b: Spot) => {
  const across = ((a.lon - b.lon + 540) % 360) - 180; // the short way, also over the date line
  return Math.hypot(across * kmLon((a.lat + b.lat) / 2), (a.lat - b.lat) * KM_LAT);
};

export const middle = (spots: Spot[]): Spot => {
  const mid = (key: keyof Spot) => {
    const all = spots.map((s) => s[key]);
    return (Math.min(...all) + Math.max(...all)) / 2;
  };
  return { lat: mid("lat"), lon: mid("lon") };
};

/** Along the surface of the Earth, for places in different countries. */
export function kmAround(a: Spot, b: Spot) {
  const [la, lb] = [(a.lat * Math.PI) / 180, (b.lat * Math.PI) / 180];
  const across = ((a.lon - b.lon) * Math.PI) / 360;
  const half = Math.sin((la - lb) / 2) ** 2 + Math.cos(la) * Math.cos(lb) * Math.sin(across) ** 2;
  return 12_742 * Math.asin(Math.min(Math.sqrt(half), 1));
}
