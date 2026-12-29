// VHF/UHF ground-wave coverage from real terrain: radial path profiles over public elevation tiles,
// 4/3-earth curvature, ground reflection, clutter, and diffraction over the dominant obstruction.
import { PNG } from 'pngjs';
import { cached, isPng, memo } from './cache.ts';
import { section, station } from './config.ts';
import { D, bearingDeg, destination, distanceKm } from '../shared/geo.ts';
import { buildingLoss } from '../shared/building.ts';
import type { BuildingSettings } from '../shared/features/reach.ts';
import type { Grid } from '../shared/types.ts';

const Z = 9;
const tiles = new Map<string, Promise<PNG | null>>();
function tile(x: number, y: number) {
  const k = x + '/' + y;
  let t = tiles.get(k);
  if (!t) {
    t = cached(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`, { feed: 'AWS terrain tiles', ttl: 90 * 86400, binary: true, check: isPng })
      .then((e) => PNG.sync.read(Buffer.from(e.body, 'base64')));
    t.catch(() => tiles.delete(k));
    if (tiles.size > 200) tiles.clear();
    tiles.set(k, t);
  }
  return t;
}
export async function elevation(lat: number, lon: number): Promise<number> {
  const n = 2 ** Z * 256;
  const px = Math.floor(((lon + 180) / 360) * n);
  const py = Math.floor(((1 - Math.asinh(Math.tan(lat * D)) / Math.PI) / 2) * n);
  const t = await tile(Math.floor(px / 256), Math.floor(py / 256));
  if (!t) return 0;
  const i = ((py % 256) * 256 + (px % 256)) * 4;
  return Math.max(0, t.data[i] * 256 + t.data[i + 1] + t.data[i + 2] / 256 - 32768);
}
/** ITU-R P.526 knife-edge loss, in dB. */
export const knifeEdge = (v: number) => (v <= -0.78 ? 0 : 6.9 + 20 * Math.log10(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1));

/**
 * Median loss in dB between a fixed antenna and a mobile. Whichever is larger of free-space and plane-earth
 * loss, plus clutter fitted to Hata's suburban curves, plus diffraction with the ITU-R P.1812 correction for
 * the terrain a single edge ignores. baseM is the fixed antenna's height above the surrounding terrain.
 * Plane-earth loss already holds what flat ground does, so only the diffraction beyond that is added.
 */
const overEdge = (v: number, km: number) => { const e = knifeEdge(v); return e + (1 - Math.exp(-e / 6)) * (10 + 0.02 * km); };
export const terrainExtra = (mhz: number, km: number, baseM: number, rxM: number, v: number) =>
  Math.max(0, overEdge(v, km) - overEdge(-2 * Math.sqrt(baseM * rxM) * Math.sqrt(2 / ((299.79 / mhz) * km * 1000)), km));
export function mobileLoss(mhz: number, km: number, baseM: number, rxM: number, v: number) {
  const free = 32.45 + 20 * Math.log10(mhz) + 20 * Math.log10(km);
  const plane = 40 * Math.log10(km * 1000) - 20 * Math.log10(baseM * rxM);
  const clutter = 4 + 20 * Math.log10(mhz / 146);
  return Math.max(free, plane) + clutter + terrainExtra(mhz, km, baseM, rxM, v);
}

export const coverage = (mhz: number, rxHeight: number) => {
  const s = station();
  const ant = s.antennas.find((a) => a.use === 'vhf');
  const radio = s.radios.find((r) => /(^|[^0-9])2\s*m\b|70\s*cm|vhf|uhf|33\s*cm|900/i.test(r.bands) && r.powerW < 100);
  const hAnt = ant?.heightM ?? 10;
  const gain = (mhz > 300 ? (ant?.gainDbi70cm ?? ant?.gainDbi) : ant?.gainDbi) ?? 2;
  const power = (radio ?? s.radios[0])?.powerW ?? 50;
  const loss = ant?.lossDb ?? 2;
  const house = section<BuildingSettings>('reach-building');
  return memo(['cov', mhz, rxHeight, s.lat, s.lon, hAnt, gain, power, loss, JSON.stringify(house)].join(), 86400, async () => {
    const maxKm = 100;
    const stepKm = 0.4;
    const nR = maxKm / stepKm;
    const nAz = 360;
    const ground = await elevation(s.lat, s.lon);
    const eirp = 30 + 10 * Math.log10(power) + gain - loss;
    const lambda = 299.79 / mhz;
    const polar = new Float32Array(nAz * (nR + 1));
    for (let a = 0; a < nAz; a++) {
      const h = new Float32Array(nR + 1);
      for (let i = 0; i <= nR; i++) {
        const p = destination(s, a, i * stepKm);
        h[i] = await elevation(p.lat, p.lon);
      }
      const h0 = ground + hAnt;
      // Height above the average terrain 3 to 15 km out, as broadcasters measure it.
      const [r0, r1] = [Math.round(3 / stepKm), Math.round(15 / stepKm)];
      const base = Math.max(hAnt, h0 - h.slice(r0, r1 + 1).reduce((t, x) => t + x, 0) / (r1 - r0 + 1));
      // The steepest climb to any ground passed so far.
      let climb = -Infinity;
      for (let i = 1; i <= nR; i++) {
        const d = i * stepKm * 1000;
        const h1 = h[i] + rxHeight;
        let v = -5;
        for (let j = 1; j < i; j++) {
          const d1 = j * stepKm * 1000;
          const bulge = (d1 * (d - d1)) / (2 * (4 / 3) * 6371000);
          const clear = h[j] + bulge - (h0 + ((h1 - h0) * d1) / d);
          const vj = clear * Math.sqrt((2 * d) / (lambda * d1 * (d - d1)));
          if (vj > v) v = vj;
        }
        const slope = Math.max(climb, (h1 - h0) / d);
        climb = Math.max(climb, (h[i] - (d * d) / (2 * (4 / 3) * 6371000) - h0) / d);
        polar[a * (nR + 1) + i] = eirp - mobileLoss(mhz, d / 1000, base, rxHeight, v) - (house.on ? buildingLoss(house, hAnt, mhz, a, d, slope) : 0);
      }
    }
    const n = 160;
    const dLat = (2 * maxKm) / 111.2 / n;
    const dLon = dLat / Math.cos(s.lat * D);
    const lat0 = s.lat - (dLat * n) / 2;
    const lon0 = s.lon - (dLon * n) / 2;
    const values: (number | null)[] = [];
    for (let r = 0; r <= n; r++) for (let c = 0; c <= n; c++) {
      const p = { lat: lat0 + r * dLat, lon: lon0 + c * dLon };
      const km = distanceKm(s, p);
      const i = Math.max(1, Math.round(km / stepKm));
      values.push(i > nR ? null : Math.round(polar[(Math.round(bearingDeg(s, p)) % 360) * (nR + 1) + i]));
    }
    const grid: Grid = { lat0, lon0, dLat, dLon, rows: n + 1, cols: n + 1, values };
    return { grid, groundM: Math.round(ground), antennaM: hAnt, eirpDbm: Math.round(eirp), mhz, building: house.on, powerW: power, antennaAssumed: !ant, radioAssumed: !radio };
  });
};
