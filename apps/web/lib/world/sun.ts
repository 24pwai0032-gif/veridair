import type { Spot } from "./geo";

const RAD = Math.PI / 180;
const NOON_2000 = Date.UTC(2000, 0, 1, 12);

/** Where the sun is straight above, to about a hundredth of a degree (Astronomical Almanac). */
export function sunOver(now: number): Spot {
  const days = (now - NOON_2000) / 86_400_000;
  const mean = (357.529 + 0.98560028 * days) * RAD;
  const along =
    (280.459 + 0.98564736 * days + 1.915 * Math.sin(mean) + 0.02 * Math.sin(2 * mean)) * RAD;
  const tilt = (23.439 - 0.00000036 * days) * RAD;
  const east = Math.atan2(Math.cos(tilt) * Math.sin(along), Math.cos(along)) / RAD;
  const turned = 280.46062 + 360.98564737 * days; // how far the Earth has turned
  return {
    lat: Math.asin(Math.sin(tilt) * Math.sin(along)) / RAD,
    lon: ((((east - turned + 180) % 360) + 360) % 360) - 180,
  };
}
