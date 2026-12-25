// Satellite positions and passes from orbital elements (SGP4).
import { json2satrec, propagate, gstime, eciToEcf, eciToGeodetic, ecfToLookAngles, type SatRec } from 'satellite.js';
import { D, EARTH_KM, unwrap, wrapLon, type LatLon } from './geo.ts';

/** epoch: when the orbit was measured. Predictions get worse as it ages. */
export type Sat = { id: number; name: string; rec: SatRec; epoch: number };
export const toSat = (o: any): Sat => ({ id: o.NORAD_CAT_ID, name: o.OBJECT_NAME, rec: json2satrec(o), epoch: Date.parse(String(o.EPOCH).replace(/Z?$/, 'Z')) });
export const compass = (az: number) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(az / 45) % 8];
export type Fix = LatLon & { alt: number };
export function locate(rec: SatRec, t: number): Fix | null {
  const date = new Date(t);
  const pv = propagate(rec, date);
  if (!pv) return null;
  const g = eciToGeodetic(pv.position, gstime(date));
  return Number.isFinite(g.latitude) ? { lat: g.latitude / D, lon: wrapLon(g.longitude / D), alt: g.height } : null;
}
export function look(rec: SatRec, o: LatLon, t: number) {
  const date = new Date(t);
  const pv = propagate(rec, date);
  if (!pv) return null;
  const a = ecfToLookAngles({ latitude: o.lat * D, longitude: o.lon * D, height: 0.1 }, eciToEcf(pv.position, gstime(date)));
  return { az: ((a.azimuth / D) + 360) % 360, el: a.elevation / D, range: a.rangeSat };
}
/** Closing speed in km/s: positive while the satellite approaches. */
export function closing(rec: SatRec, o: LatLon, t: number) {
  const a = look(rec, o, t - 500);
  const b = look(rec, o, t + 500);
  return a && b ? a.range - b.range : 0;
}
export const footprintKm = (alt: number) => EARTH_KM * Math.acos(EARTH_KM / (EARTH_KM + alt));
export function track(rec: SatRec, t: number, from: number, to: number, stepMin = 1): [number, number][] {
  const out: [number, number][] = [];
  for (let m = from; m <= to; m += stepMin) { const p = locate(rec, t + m * 60000); if (p) out.push([p.lon, p.lat]); }
  return unwrap(out);
}
export type Pass = { sat: Sat; start: number; end: number; peak: number; maxEl: number; azStart: number; azEnd: number };
export function passes(sat: Sat, o: LatLon, from: number, hours: number, minEl: number): Pass[] {
  const out: Pass[] = [];
  const el = (t: number) => look(sat.rec, o, t)?.el ?? -90;
  const cross = (a: number, b: number) => { const up = el(b) > 0; while (b - a > 1000) { const m = (a + b) / 2; if (el(m) > 0 === up) b = m; else a = m; } return b; };
  const STEP = 30000;
  // Step back so that a pass already under way keeps its true start.
  let t = from - 25 * 60000;
  let prev = el(t);
  let start = 0, peak = 0, max = -90;
  for (; t < from + hours * 3600000; t += STEP) {
    const e = el(t + STEP);
    if (prev <= 0 && e > 0) { start = cross(t, t + STEP); max = -90; }
    if (start && e > max) { max = e; peak = t + STEP; }
    if (prev > 0 && e <= 0 && start) {
      const end = cross(t, t + STEP);
      if (max >= minEl && end > from) out.push({ sat, start, end, peak, maxEl: max, azStart: look(sat.rec, o, start)!.az, azEnd: look(sat.rec, o, end)!.az });
      start = 0;
    }
    prev = e;
  }
  return out;
}
