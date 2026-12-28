// The earlier HF model (version 0.2.0), kept only for 6 m. The newer one in propagation.ts beat it on 160 to 10 m
// against WSPR reports it had never seen, but did worse on 6 m. Neither is good there.
import { D, EARTH_KM, altitudeDeg, bearingDeg, clamp, destination, distanceKm, geomagneticLat, subsolar, type LatLon } from './geo.ts';
import { antennaGain, foE, gridValue, hop, hopMuf, noiseDbm, type Ionosphere, type PathInput, type PathResult } from './propagation.ts';

const TUNING = { auroraDb: 3, excessDb: 6, nightF2: 2.2, noonF2: 7, hopLossDb: 4 };
const F2_H = 300;
const E_H = 110;

function modelFoF2(p: LatLon, t: number, ssn: number): number {
  // The F2 peak lags the sun by roughly an hour.
  const alt = altitudeDeg(p, subsolar(t - 3600000));
  const day = 1 / (1 + Math.exp(-(alt + 4) / 7));
  const strength = 0.55 + 0.45 * Math.max(0, Math.sin(alt * D)) ** 0.5;
  const gm = Math.abs(geomagneticLat(p));
  const anomaly = 1 + 0.35 * Math.exp(-(((gm - 15) / 12) ** 2));
  const night = (TUNING.nightF2 + 0.017 * ssn) * (1 + 0.4 * Math.exp(-((gm / 25) ** 2)));
  const noon = (TUNING.noonF2 + 0.042 * ssn) * strength * anomaly;
  return Math.max(night, night + (noon - night) * day);
}

/** Climatology scaled by nearby measurements (Gaussian weight, 1800 km). */
function ionoAt(p: LatLon, iono: Ionosphere, t = iono.time): { fof2: number; m3000: number } {
  let w = 0.35;
  let ratio = 0;
  let mw = 0.35;
  let m = 0.35 * 3.05;
  for (const s of iono.soundings) {
    const d = distanceKm(p, s);
    if (d > 5500) continue;
    const k = Math.exp(-((d / 1800) ** 2)) * s.confidence;
    w += k;
    ratio += k * Math.log(s.fof2 / modelFoF2(s, s.time, iono.ssn));
    mw += k;
    m += k * s.md;
  }
  // Measurements say less and less about later hours.
  const fade = Math.exp(-Math.abs(t - iono.time) / (8 * 3600000));
  return { fof2: modelFoF2(p, t, iono.ssn) * Math.exp((ratio / w) * fade), m3000: clamp(m / mw, 2.4, 4) };
}

/** Best sky-wave mode between two points. snr is in 2500 Hz, the usual WSPR/FT8 reference. */
export function sixMetrePath(o: PathInput): PathResult {
  const { tx, rx, mhz, iono } = o;
  const t = o.time ?? iono.time;
  const km = Math.max(distanceKm(tx, rx), 30);
  const az = bearingDeg(tx, rx);
  const back = bearingDeg(rx, tx);
  const at = (d: number) => {
    const p = destination(tx, az, d);
    const key = '6m' + Math.round(p.lat / 2) + ',' + Math.round(p.lon / 3);
    let v = o.cache?.get(key);
    if (!v) { v = ionoAt(p, iono, t); o.cache?.set(key, v); }
    return { p, ...v };
  };
  const pt = 30 + 10 * Math.log10(o.powerW);
  const noise = noiseDbm(mhz, o.noise);
  let best: PathResult = { snr: -200, muf: 0, hops: 0, mode: '-', elev: 0, km };

  const tryMode = (layer: 'F2' | 'E', n: number) => {
    const h = layer === 'F2' ? F2_H : E_H;
    const d = km / n;
    const g = hop(d, h);
    if (g.elev < 1.5) return;
    let muf = Infinity;
    let absorb = 0;
    let screened = 0;
    const secD = 1 / Math.sqrt(1 - ((EARTH_KM * Math.cos(g.elev * D)) / (EARTH_KM + E_H)) ** 2);
    for (let i = 0; i < n; i++) {
      const c = at(d * (i + 0.5));
      const e = foE(c.p, t, iono.ssn);
      const eMuf = e * hop(Math.min(d, 2200), E_H).secPhi;
      muf = Math.min(muf, layer === 'F2' ? hopMuf(c.fof2, c.m3000, d) : eMuf);
      // Two D-layer crossings per hop, one each side of the reflection.
      for (const frac of [0.12, 0.88]) {
        const q = destination(tx, az, d * (i + frac));
        const fe = foE(q, t, iono.ssn);
        const index = Math.max(0, -0.04 + Math.exp(-2.937 + 0.8445 * fe));
        absorb += (0.5 * 677.2 * index * secD) / ((mhz + 1.3) ** 1.98 + 10.2);
        const haf = iono.drap ? gridValue(iono.drap, q.lat, q.lon) : 0;
        if (haf) absorb += 0.5 * (haf / mhz) ** 1.5 * secD;
        const edge = 67 - 2 * iono.kp;
        absorb += (((1 + iono.kp) * TUNING.auroraDb) / mhz) * 0.5 * Math.exp(-(((Math.abs(geomagneticLat(q)) - edge) / 5) ** 2));
        // The E layer blocks low-angle rays before they reach F2.
        if (layer === 'F2' && mhz < fe * secD * 0.95) screened += 4;
      }
    }
    const over = mhz / muf;
    // Day-to-day spread: signals weaken approaching the MUF and fade quickly beyond it.
    const above = over <= 0.9 ? 0 : over <= 1 ? 20 * (over - 0.9) : 2 + Math.min(62, 36 * Math.sqrt(over - 1));
    const fspl = 32.45 + 20 * Math.log10(mhz) + 20 * Math.log10(g.slant * n);
    const snr = pt + antennaGain(o.txAnt ?? null, mhz, g.elev, az) + antennaGain(o.rxAnt ?? null, mhz, g.elev, back) -
      fspl - absorb - above - screened - TUNING.hopLossDb * (n - 1) - TUNING.excessDb - noise;
    if (snr > best.snr) best = { snr, muf, hops: n, mode: n + layer, elev: g.elev, km };
  };

  const nF = Math.max(1, Math.ceil(km / 3700));
  for (let n = nF; n <= nF + 3; n++) tryMode('F2', n);
  const nE = Math.max(1, Math.ceil(km / 2000));
  if (nE <= 2) for (let n = nE; n <= nE + 1; n++) tryMode('E', n);
  return best;
}
