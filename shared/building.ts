// One building beside a VHF or UHF antenna, as a thin upright screen. Edges after ITU-R P.526-16 section 5.1, walls
// after P.2109-2. Doubling the wall loss for the way in and the way out is our own assumption.
import { D } from './geo.ts';
import { edgeLoss } from './reach.ts';

export type Building = {
  /** From the antenna to the building, degrees true. */
  bearing: number;
  widthM: number;
  /** Top above the ground at the mast. */
  heightM: number;
  /** From the antenna to the middle of the building. */
  distanceM: number;
  walls: 'wood' | 'metal';
};
const WALLS = { wood: [12.64, 3.72, 0.96], metal: [28.19, -3, 8.48] } as const;
export function wallLoss(walls: Building['walls'], mhz: number): number {
  const [r, a, b] = WALLS[walls];
  const x = Math.log10(mhz / 1000);
  return r + a * x + b * x * x;
}
/** Extra loss toward a bearing, dB. slope is the rise over run at which the path leaves the antenna. */
export function buildingLoss(b: Building, antennaM: number, mhz: number, bearing: number, distanceM: number, slope: number): number {
  const off = ((bearing - b.bearing + 540) % 360) - 180;
  if (Math.abs(off) >= 90) return 0;
  const l = 299.79 / mhz;
  const d1 = Math.max(b.distanceM / Math.cos(off * D), l);
  if (distanceM <= 2 * d1) return 0;
  const q = Math.sqrt((2 * distanceM) / (l * d1 * (distanceM - d1)));
  const y = b.distanceM * Math.tan(off * D);
  const edges = [(b.heightM - (antennaM + slope * d1)) * q, (b.widthM / 2 + y) * Math.cos(off * D) * q, (b.widthM / 2 - y) * Math.cos(off * D) * q];
  const power = edges.reduce((s, v) => s + 10 ** (-edgeLoss(v) / 10), 10 ** ((-2 * wallLoss(b.walls, mhz)) / 10));
  return Math.max(0, -10 * Math.log10(power));
}
/** The steepest climb a path needs. km and m are the ground from the antenna outward; a and b are antenna heights above sea level. */
export function launchSlope(km: readonly number[], m: readonly number[], a: number, b: number): number {
  const d = km[km.length - 1];
  let s = (b - a) / (d * 1000);
  for (let i = 1; i < km.length - 1; i++) s = Math.max(s, (m[i] + (500 * km[i] * (d - km[i])) / (6371 * (4 / 3)) - a) / (km[i] * 1000));
  return s;
}
