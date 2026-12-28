// Fast HF sky-wave estimate, driven by live ionosonde data.
//
// Method: a simple climatology gives foF2 everywhere; live KC2G/GIRO ionosonde readings pull it
// towards what is being measured now. Each path is then tried with several hop counts, using
// ITU-R P.533-style terms: spherical hop geometry, D-layer absorption, above-the-MUF loss, ground
// reflections and P.372 man-made noise. Sporadic E is a seasonal average, not a forecast. It is an
// estimate, not VOACAP: no atmospheric (lightning) noise and no per-hour statistical tables. The app
// scores it against real WSPR reports so you can see how far to trust it.
import { D, EARTH_KM, altitudeDeg, clamp, destination, distanceKm, bearingDeg, geomagneticLat, subsolar, type LatLon } from './geo.ts';
import { sixMetrePath } from './six-metres.ts';
import type { Antenna, Grid } from './types.ts';

export type Sounding = LatLon & { name: string; time: number; fof2: number; md: number; mufd: number; confidence: number };
export type Ionosphere = {
  time: number;
  ssn: number;
  kp: number;
  /** Finished 3-hour Kp values, oldest first. The F2 layer answers to the last day or so, not just to now. */
  kpHistory?: number[];
  soundings: Sounding[];
  /** NOAA D-RAP: highest frequency (MHz) suffering 1 dB of flare or proton absorption. */
  drap?: Grid | null;
  /** What the estimate stands on: when solar data was last fetched (null: a guess is used) and how many live ionosondes. */
  basis?: { solarAt: number | null; soundings: number };
};

/** Fitted to WSPR reports from 13 days and eight world regions; see the README. */
export const TUNING = { auroraDb: 3, excessDb: 4, nightF2: 2.5, noonF2: 6.8, hopLossDb: 4 };

let sunAt = NaN;
let sunNow: LatLon = { lat: 0, lon: 0 };
const sun = (t: number) => (t === sunAt ? sunNow : ((sunAt = t), (sunNow = subsolar(t))));
/** Near +1 in local midsummer, -1 in local midwinter, 0 at the equator. */
const summer = (p: LatLon, t: number) => (sun(t).lat / 23.44) * Math.tanh(p.lat / 20);

/** The ap index (linear) for Kp in thirds, 0 to 9. */
const AP = [0, 2, 3, 4, 5, 6, 7, 9, 12, 15, 18, 22, 27, 32, 39, 48, 56, 67, 80, 94, 111, 132, 154, 179, 207, 236, 300, 400];
/** Recent geomagnetic storminess, 0 (quiet) towards 1, remembered for about 12 hours. */
export function stormIndex(iono: Pick<Ionosphere, 'kp' | 'kpHistory'>): number {
  const h = iono.kpHistory?.length ? iono.kpHistory : [iono.kp];
  let s = 0;
  let w = 0;
  for (let i = h.length - 1, k = 1; i >= 0; i--, k *= Math.exp(-3 / 12)) {
    s += k * AP[clamp(Math.round(h[i] * 3), 0, 27)];
    w += k;
  }
  const x = Math.max(0, s / w - 7);
  return x / (x + 60);
}

/** M(3000)F2: how much further than straight up the F2 layer can bend a signal. Lower at night, in summer and with an active sun. */
export function modelM3000(p: LatLon, t: number, ssn: number): number {
  const day = 1 / (1 + Math.exp(-(altitudeDeg(p, sun(t)) + 4) / 7));
  return 3.1 - (0.3 * (ssn - 60)) / 100 - 0.15 * (1 - day) - 0.25 * day * summer(p, t);
}

/** Sporadic E on a good day (foEs, MHz): strongest in local summer, before noon and near sunset, weak at high latitudes. */
export function modelFoEs(p: LatLon, t: number): number {
  const s = summer(p, t);
  const hour = (((t / 3600000 + p.lon / 15) % 24) + 24) % 24;
  const belt = 1 / (1 + Math.exp((Math.abs(geomagneticLat(p)) - 58) / 4));
  const daily = 0.6 * Math.cos((hour - 13.5) * 15 * D) + 0.4 * Math.cos((hour - 8.5) * 30 * D);
  return Math.max(1, 2.6 + belt * (3.8 * Math.max(0, s) + 2.5 * daily * (0.5 + 0.5 * s)));
}
/** One sporadic-E reflection, dB, after ITU-R P.534. ratio is the frequency over foEs. */
const esLoss = (km: number, ratio: number) =>
  (40 / (1 + km / 130 + (km / 250) ** 2) + 0.2 * (km / 2600) ** 2) * ratio * ratio + Math.exp((km - 1660) / 280);

/** storm comes from stormIndex: storms thin the F2 layer away from the equator, most of all in summer. */
export function modelFoF2(p: LatLon, t: number, ssn: number, storm = 0): number {
  // The F2 peak lags the sun by roughly an hour.
  const alt = altitudeDeg(p, sun(t - 3600000));
  const day = 1 / (1 + Math.exp(-(alt + 4) / 7));
  const strength = 0.55 + 0.45 * Math.max(0, Math.sin(alt * D)) ** 0.5;
  const gm = Math.abs(geomagneticLat(p));
  const anomaly = 1 + 0.6 * Math.exp(-(((gm - 15) / 12) ** 2));
  const night = (TUNING.nightF2 + 0.017 * ssn) * (1 + 0.4 * Math.exp(-((gm / 25) ** 2)));
  const noon = (TUNING.noonF2 + 0.042 * ssn) * strength * anomaly * (1 - (0.15 + (0.1 * ssn) / 100) * summer(p, t));
  const drop = (0.6 * storm * (0.5 + 0.5 * summer(p, t))) / (1 + Math.exp((45 - gm) / 6));
  return Math.max(night, night + (noon - night) * day) * Math.exp(-drop);
}

/** Climatology scaled by nearby measurements (Gaussian weight, 1800 km). */
export function ionoAt(p: LatLon, iono: Ionosphere, t = iono.time): { fof2: number; m3000: number } {
  const storm = stormIndex(iono);
  let w = 0.35;
  let ratio = 0;
  let m = 0;
  for (const s of iono.soundings) {
    const d = distanceKm(p, s);
    if (d > 5500) continue;
    const k = Math.exp(-((d / 1800) ** 2)) * s.confidence;
    w += k;
    ratio += k * Math.log(s.fof2 / modelFoF2(s, s.time, iono.ssn, storm));
    m += k * (s.md - modelM3000(s, s.time, iono.ssn));
  }
  // Measurements say less and less about later hours.
  const fade = Math.exp(-Math.abs(t - iono.time) / (8 * 3600000));
  return { fof2: modelFoF2(p, t, iono.ssn, storm) * Math.exp((ratio / w) * fade), m3000: clamp(modelM3000(p, t, iono.ssn) + (m / w) * fade, 2.4, 4) };
}

/** Elevation angle and slant length for one hop reflecting at height h. */
export function hop(km: number, h: number): { elev: number; slant: number; secPhi: number } {
  const th = Math.max(km, 1) / (2 * EARTH_KM);
  const elev = Math.atan2(Math.cos(th) - EARTH_KM / (EARTH_KM + h), Math.sin(th));
  const slant = (2 * Math.sin(th) * (EARTH_KM + h)) / Math.cos(elev);
  const sinPhi = (EARTH_KM * Math.cos(elev)) / (EARTH_KM + h);
  return { elev: elev / D, slant, secPhi: 1 / Math.sqrt(1 - sinPhi * sinPhi) };
}

const F2_H = 300;
const E_H = 110;
const SEC3000 = hop(3000, F2_H).secPhi;

export function hopMuf(fof2: number, m3000: number, km: number): number {
  // Curved-layer factor: exactly foF2 straight up, foF2 x M(3000) at 3000 km.
  const s = hop(Math.min(km, 3800), F2_H).secPhi;
  return fof2 * (1 + ((s - 1) * (m3000 - 1)) / (SEC3000 - 1));
}

export function foE(p: LatLon, t: number, ssn: number): number {
  const c = Math.sin(altitudeDeg(p, sun(t)) * D);
  return Math.max(0.5, 0.9 * ((180 + 1.44 * ssn) * Math.max(0, c)) ** 0.25);
}

export function gridValue(g: Grid, lat: number, lon: number): number | null {
  const r = Math.round((lat - g.lat0) / g.dLat);
  let c = Math.round((lon - g.lon0) / g.dLon);
  if (g.cols * g.dLon >= 359) c = ((c % g.cols) + g.cols) % g.cols;
  if (r < 0 || c < 0 || r >= g.rows || c >= g.cols) return null;
  return g.values[r * g.cols + c];
}

export function antennaGain(a: Antenna | null, mhz: number, elevDeg: number, azDeg: number): number {
  if (!a) return 0;
  const loss = a.lossDb ?? 1;
  const dAz = a.azimuthDeg === undefined ? 0 : (azDeg - a.azimuthDeg) * D;
  // Ground falling away towards the azimuth acts like a higher takeoff angle that way.
  const el = clamp(elevDeg + (a.groundSlopeDeg ?? 0) * Math.cos(dAz), 0.5, 90) * D;
  if (a.type === 'vertical' || a.type === 'collinear') {
    // Low-angle radiator over real earth.
    return a.gainDbi + 20 * Math.log10(Math.max(0.05, Math.cos(el))) - 6 * Math.exp(-el / D / 6) - loss;
  }
  const h = ((a.heightM + (a.endHeightM ?? a.heightM)) / 2) * 1;
  const k = (2 * Math.PI * mhz) / 299.79;
  // Direct plus ground-reflected wave with an imperfect (0.85) reflection.
  const phase = 2 * k * h * Math.sin(el);
  const ground = 10 * Math.log10(Math.max(0.01, 1 + 0.7225 - 1.7 * Math.cos(phase)));
  let az = 0;
  if (a.type === 'yagi' && a.azimuthDeg !== undefined) az = -Math.min(20, 12 * (Math.abs(((dAz / D + 540) % 360) - 180) / 60) ** 2);
  // A wire favours broadside at low angles, much less so overhead.
  if (a.type === 'wire' && a.azimuthDeg !== undefined) az = -5 * Math.cos(dAz) ** 2 * Math.cos(el) ** 2;
  return a.gainDbi + ground + az - loss;
}

/** P.372 man-made noise plus galactic noise, as dBm in 2500 Hz. */
export function noiseDbm(mhz: number, env: 'quiet' | 'rural' | 'residential' = 'rural'): number {
  const l = Math.log10(mhz);
  const man = env === 'residential' ? 72.5 - 27.7 * l : env === 'rural' ? 67.2 - 27.7 * l : 53.6 - 28.6 * l;
  const gal = mhz > 5 ? 52 - 23 * l : 0;
  return -174 + 10 * Math.log10(10 ** (man / 10) + 10 ** (gal / 10)) + 10 * Math.log10(2500);
}

export type PathResult = { snr: number; muf: number; hops: number; mode: string; elev: number; km: number };
export type PathInput = {
  tx: LatLon; rx: LatLon; mhz: number; powerW: number; iono: Ionosphere; time?: number;
  txAnt?: Antenna | null; rxAnt?: Antenna | null; noise?: 'quiet' | 'rural' | 'residential';
  cache?: Map<string, { fof2: number; m3000: number }>;
};

/** A horizontal antenna near the ground hears less noise as well as less signal; half of the theoretical drop fits best. dB. */
function lowAntennaNoise(a: Antenna, mhz: number): number {
  if (a.type === 'vertical' || a.type === 'collinear') return 0;
  const x = ((4 * Math.PI * mhz) / 299.79) * ((a.heightM + (a.endHeightM ?? a.heightM)) / 2);
  return x > 0 ? 5 * Math.log10((1.7225 - (1.7 * Math.sin(x)) / x) / 1.7225) : 0;
}

/** Best sky-wave mode between two points. snr is in 2500 Hz, the usual WSPR/FT8 reference. */
export function predictPath(o: PathInput): PathResult {
  if (o.mhz > 30) return sixMetrePath(o);
  const { tx, rx, mhz, iono } = o;
  const t = o.time ?? iono.time;
  const km = Math.max(distanceKm(tx, rx), 30);
  const az = bearingDeg(tx, rx);
  const back = bearingDeg(rx, tx);
  const at = (d: number) => {
    const p = destination(tx, az, d);
    const key = Math.round(p.lat / 2) + ',' + Math.round(p.lon / 3);
    let v = o.cache?.get(key);
    if (!v) { v = ionoAt(p, iono, t); o.cache?.set(key, v); }
    return { p, ...v };
  };
  const pt = 30 + 10 * Math.log10(o.powerW);
  // How far below 7 MHz, 0 to 1: the lowest bands lose less at each hop and more elsewhere.
  const low = Math.max(0, 1 - mhz / 7);
  const noise = noiseDbm(mhz, o.noise) + (o.rxAnt ? lowAntennaNoise(o.rxAnt, mhz) : 0);
  let best: PathResult = { snr: -200, muf: 0, hops: 0, mode: '-', elev: 0, km };

  const tryMode = (layer: 'F2' | 'E' | 'Es', n: number) => {
    const h = layer === 'F2' ? F2_H : E_H;
    const d = km / n;
    const g = hop(d, h);
    if (g.elev < 1.5) return;
    let muf = Infinity;
    let absorb = 0;
    let screened = 0;
    let es = 0;
    const secD = 1 / Math.sqrt(1 - ((EARTH_KM * Math.cos(g.elev * D)) / (EARTH_KM + E_H)) ** 2);
    for (let i = 0; i < n; i++) {
      const c = at(d * (i + 0.5));
      const eBend = () => hop(Math.min(d, 2200), E_H).secPhi;
      if (layer === 'Es') {
        const f = modelFoEs(c.p, t);
        es += esLoss(d, mhz / f);
        muf = Math.min(muf, f * eBend());
      } else if (layer === 'E') muf = Math.min(muf, foE(c.p, t, iono.ssn) * eBend());
      // Only the first and last hop limit a long path: in between, signals often travel along the layer.
      else if (i === 0 || i === n - 1) muf = Math.min(muf, hopMuf(c.fof2, c.m3000, d));
      // Two D-layer crossings per hop, one each side of the reflection.
      for (const frac of [0.12, 0.88]) {
        const q = destination(tx, az, d * (i + frac));
        const fe = foE(q, t, iono.ssn);
        const index = Math.max(0, -0.04 + Math.exp(-2.937 + 0.8445 * fe));
        absorb += (0.6 * 677.2 * index * secD) / ((mhz + 1.3) ** 1.98 + 10.2);
        const haf = iono.drap ? gridValue(iono.drap, q.lat, q.lon) : 0;
        if (haf) absorb += 0.5 * (haf / mhz) ** 1.5 * secD;
        const edge = 70 - 2 * iono.kp;
        absorb += (((1 + iono.kp) * TUNING.auroraDb) / mhz) * 0.5 * Math.exp(-(((Math.abs(geomagneticLat(q)) - edge) / 5) ** 2));
        // The E layer blocks low-angle rays before they reach F2.
        if (layer === 'F2' && mhz < fe * secD * 0.95) screened += 4;
      }
    }
    const over = mhz / muf;
    // Day-to-day spread: signals weaken approaching the MUF and fade quickly beyond it.
    const above = layer === 'Es' ? es : over <= 0.9 ? 0 : over <= 1 ? 20 * (over - 0.9) : 2 + Math.min(62, 80 * (over - 1) ** 0.4);
    const fspl = 32.45 + 20 * Math.log10(mhz) + 20 * Math.log10(g.slant * n);
    const snr = pt + antennaGain(o.txAnt ?? null, mhz, g.elev, az) + antennaGain(o.rxAnt ?? null, mhz, g.elev, back) -
      fspl - absorb - above - screened - (TUNING.hopLossDb - 2 * low) * Math.min(n - 1, 2) - 4 * Math.max(0, n - 3) - TUNING.excessDb - 4 * low - noise;
    if (snr > best.snr) best = { snr, muf, hops: n, mode: n + layer, elev: g.elev, km };
  };

  const nF = Math.max(1, Math.ceil(km / 3700));
  for (let n = nF; n <= nF + 3; n++) tryMode('F2', n);
  const nE = Math.max(1, Math.ceil(km / 2000));
  if (nE <= 2) for (let n = nE; n <= nE + 1; n++) tryMode('E', n);
  if (mhz > 10 && nE <= 2) tryMode('Es', nE);
  return best;
}

/**
 * Chance (0 to 1) that one station picked at random among those listening at the far end copies the signal.
 * Real stations differ widely in antenna, noise and terrain, and the model has errors of its own, so an even chance
 * takes about 30 dB more than the bare minimum. Fitted to 13 days of WSPR reports; refit it whenever predictPath changes.
 */
export function reliability(snr: number, needed: number, mhz: number): number {
  const octaves = Math.log2(mhz / 10);
  // 6 m has its own model, and few reports to fit.
  const [even, spread] = mhz > 30 ? [20, 14] : [30.7 + 8 * octaves, 20 + 3.3 * octaves];
  const at = (need: number) => 1 / (1 + Math.exp(-(snr - need - even) / (spread * Math.exp(-0.021 * (need + 28)))));
  // The narrower spread of harder modes would otherwise pass easier ones for very strong signals.
  return Math.min(at(needed), at(-28));
}

/** Skill of this model on the seven test days, as listed in the README. 0 is chance, 1 is perfect. */
export const TEST_SKILL: Record<string, number> = {
  '160m': 0.53, '80m': 0.48, '60m': 0.49, '40m': 0.39, '30m': 0.38, '20m': 0.30, '17m': 0.29, '15m': 0.29, '12m': 0.25, '10m': 0.24, '6m': 0.16,
};
export const skillWord = (k: number | null) => (k === null ? 'Too little data' : k >= 0.4 ? 'Good' : k >= 0.2 ? 'Fair' : k >= 0.1 ? 'Weak' : 'None');

export function coverageGrid(o: Omit<PathInput, 'rx'>, step = 5): Grid {
  const rows = Math.floor(170 / step) + 1;
  const cols = Math.round(360 / step);
  const cache = new Map();
  const values: number[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    values.push(Math.round(predictPath({ ...o, cache, rx: { lat: -85 + r * step, lon: -180 + c * step } }).snr * 10) / 10);
  }
  return { lat0: -85, lon0: -180, dLat: step, dLon: step, rows, cols, values };
}

export const REGIONS: { id: string; name: string; points: LatLon[] }[] = [
  { id: 'NA-E', name: 'N America E', points: [{ lat: 41, lon: -75 }, { lat: 33, lon: -84 }, { lat: 45, lon: -75 }] },
  { id: 'NA-W', name: 'N America W', points: [{ lat: 37, lon: -121 }, { lat: 47, lon: -122 }, { lat: 39, lon: -105 }] },
  { id: 'CAR', name: 'Caribbean', points: [{ lat: 18, lon: -66 }, { lat: 10, lon: -84 }] },
  { id: 'SA', name: 'S America', points: [{ lat: -23, lon: -46 }, { lat: -34, lon: -58 }, { lat: -12, lon: -77 }] },
  { id: 'EU', name: 'Europe', points: [{ lat: 51, lon: 0 }, { lat: 50, lon: 10 }, { lat: 41, lon: 13 }, { lat: 59, lon: 18 }] },
  { id: 'AF', name: 'Africa', points: [{ lat: -26, lon: 28 }, { lat: 7, lon: 3 }, { lat: -1, lon: 37 }] },
  { id: 'ME', name: 'Middle East', points: [{ lat: 32, lon: 35 }, { lat: 25, lon: 51 }] },
  { id: 'AS', name: 'E Asia', points: [{ lat: 36, lon: 138 }, { lat: 31, lon: 114 }] },
  { id: 'OC', name: 'Oceania', points: [{ lat: -34, lon: 151 }, { lat: -37, lon: 175 }, { lat: 21, lon: -157 }] },
];
