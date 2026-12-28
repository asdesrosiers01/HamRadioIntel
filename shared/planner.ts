// Path planner: which band, at what hour, to one place. Recent WSPR reports lead; the HF model only fills gaps.
import { D, clamp, distanceKm, fromGrid, toGrid, type LatLon } from './geo.ts';
import { MODES, type Mode } from './bands.ts';
import { antennaGain, hop, reliability } from './propagation.ts';
import type { Antenna } from './types.ts';

/** slopeAzimuthDeg is the direction in which the ground falls. */
export type PlanAntenna = Antenna & { slopeAzimuthDeg?: number };
/** One band and UTC hour. link is the SNR that a 1 mW transmitter would give, in 2500 Hz. */
export type Row = { band: string; h: number; days: number; n: number; link: number };
export type Evidence = { state: 'ok' | 'stale' | 'off' | 'near' | 'error'; at: number | null; reason: string; rows: Row[]; bandDays: Record<string, number> };
export type PlannerReply = {
  time: number;
  /** The current hour, ms. */
  start: number;
  place: LatLon & { grid: string };
  km: number; bearing: number; back: number; watts: number; antenna: Antenna; reference: Antenna;
  evidence: Evidence;
  /** SNR for each of 24 hours from start, from the model alone. */
  model: Record<string, number[]>;
  basisOk: boolean;
  sun: { here: boolean[]; there: boolean[] };
  storm: string | null;
};

export const PERIOD_S = 10800;
/** The week asked for ends on a 3-hour mark at least 30 minutes ago, so that the newest hour is complete. */
export const periodEnd = (nowMs: number) => Math.floor((nowMs / 1000 - 1800) / PERIOD_S) * PERIOD_S;

/** Middle of the 4-character grid square, so that exact places never leave the computer. */
export const squareOf = (p: LatLon): LatLon => fromGrid(toGrid(p.lat, p.lon, 4))!;
export const NEAR_KM = 300;
/** Text of a latitude and longitude test around c. what is tx or rx. */
export function boxTest(what: 'tx' | 'rx', c: LatLon, km: number): string {
  const dLat = km / 111.2;
  const f = (x: number) => x.toFixed(1);
  const lat = what + '_lat BETWEEN ' + f(Math.max(-90, c.lat - dLat)) + ' AND ' + f(Math.min(90, c.lat + dLat));
  const dLon = Math.min(180, dLat / Math.max(1e-6, Math.cos(c.lat * D)));
  if (dLon >= 180) return lat;
  const [a, b] = [c.lon - dLon, c.lon + dLon];
  const name = what + '_lon';
  if (a < -180) return lat + ' AND (' + name + ' >= ' + f(a + 360) + ' OR ' + name + ' <= ' + f(b) + ')';
  if (b > 180) return lat + ' AND (' + name + ' >= ' + f(a) + ' OR ' + name + ' <= ' + f(b - 360) + ')';
  return lat + ' AND ' + name + ' BETWEEN ' + f(a) + ' AND ' + f(b);
}
/** Half-widths of the home and place boxes, km. */
export const boxSizes = (km: number) => ({ home: clamp(0.1 * km, 100, 300), place: clamp(0.1 * km, 100, 500) });
export function weekQuery(home: LatLon, place: LatLon, end: number): string {
  const size = boxSizes(distanceKm(home, place));
  const [ht, hr, pt, pr] = [boxTest('tx', home, size.home), boxTest('rx', home, size.home), boxTest('tx', place, size.place), boxTest('rx', place, size.place)];
  return 'SELECT band, toHour(time, \'UTC\') AS h, groupUniqArray(intDiv(' + end + ' - toUnixTimestamp(time) - 1, 86400)) AS days, count() AS n, quantileExact(0.5)(snr - power) AS link' +
    ' FROM wspr.rx WHERE time >= toDateTime(' + (end - 604800) + ') AND time < toDateTime(' + end + ') AND band IN (1,3,5,7,10,14,18,21,24,28,50)' +
    ' AND ((' + ht + ' AND ' + pr + ') OR (' + hr + ' AND ' + pt + ')) GROUP BY band, h ORDER BY band, h FORMAT JSONCompact';
}

/** The three lowest useful arrival angles for F2 hops, degrees. */
export function arrivalAngles(distance: number): number[] {
  const km = Math.max(30, distance);
  const out: number[] = [];
  for (let n = Math.max(1, Math.ceil(km / 3700)); out.length < 3; n++) { const e = hop(km / n, 300).elev; if (e >= 1.5) out.push(e); }
  return out;
}
/** Saved slopes fall along azimuthDeg. A slope without a direction cannot be used, so it is dropped. */
export function planAntenna(a: Antenna): PlanAntenna {
  return a.groundSlopeDeg && a.azimuthDeg !== undefined ? { ...a, slopeAzimuthDeg: a.azimuthDeg } : { ...a, groundSlopeDeg: undefined };
}
export const slopeToward = (a: PlanAntenna, az: number) => (a.slopeAzimuthDeg === undefined ? 0 : (a.groundSlopeDeg ?? 0) * Math.cos((az - a.slopeAzimuthDeg) * D));
export const gainAt = (a: PlanAntenna, mhz: number, elev: number, az: number) => antennaGain({ ...a, groundSlopeDeg: undefined }, mhz, elev + slopeToward(a, az), az);
/** Mean power gain over the arrival angles, dBi. */
export function pathGain(a: PlanAntenna, mhz: number, km: number, az: number): number {
  const e = arrivalAngles(km);
  return 10 * Math.log10(e.reduce((s, x) => s + 10 ** (gainAt(a, mhz, x, az) / 10), 0) / e.length);
}

/** Reports must fall on this many of the 7 days before a band's silence means anything. */
export const WATCHED_DAYS = 3;
export const watched = (e: Evidence, band: string) => (e.bandDays[band] ?? 0) >= WATCHED_DAYS;
/** In how many of 100 such hours a typical WSPR station there would hear you well enough, for UTC hours 0 to 23. diff: your antenna against the reference, dB. */
export function wsprChances(rows: readonly Row[], mode: Mode, watts: number, diff: number): number[] {
  const at = new Map(rows.map((r) => [r.h, r]));
  const links = rows.map((r) => r.link).sort((a, b) => a - b);
  const middle = links[Math.floor((links.length - 1) / 2)];
  const d = (h: number) => at.get((h + 24) % 24)?.days ?? 0;
  return Array.from({ length: 24 }, (_, h) => {
    const open = (d(h - 1) + 2 * d(h) + d(h + 1)) / 28;
    const r = at.get(h);
    const snr = (r && r.n >= 5 ? r.link : middle) + 30 + 10 * Math.log10(watts) + clamp(diff, -20, 20);
    // The narrower spread than reliability() came from held-out hours: these links are measured, not modelled.
    return open ? Math.min(95, Math.round((100 * open) / (1 + Math.exp((MODES[mode] - snr) / 3)))) : 0;
  });
}
/** Without reports a band gets no number, only a hint. */
export const modelPossible = (snr: number, mode: Mode, mhz: number) => reliability(snr, MODES[mode], mhz) >= 0.1;

export type Window = { from: number; hours: number; peak: number; peakAt: number; mean: number };
/** Runs of hours at or above least, on the circle of UTC hours, best first. */
export function windows(chances: readonly number[], least: number): Window[] {
  const on = (h: number) => chances[(h + 24) % 24] >= least;
  const all = chances.every((c) => c >= least);
  const out: Window[] = [];
  for (let h = 0; h < 24; h++) {
    if (all ? h > 0 : !on(h) || on(h - 1)) continue;
    let hours = 1;
    while (hours < 24 && on(h + hours)) hours++;
    const run = Array.from({ length: hours }, (_, i) => chances[(h + i) % 24]);
    const peak = Math.max(...run);
    out.push({ from: h, hours, peak, peakAt: (h + run.indexOf(peak)) % 24, mean: run.reduce((a, b) => a + b, 0) / hours });
  }
  return out.sort((a, b) => b.peak - a.peak || b.mean - a.mean || b.hours - a.hours);
}

/** How far the ground must keep falling for a slope to count in full: the far edge of the first Fresnel zone, m. */
export function slopeReach(mhz: number, heightM: number, angleDeg: number): number {
  const psi = Math.max(1, angleDeg) * D;
  const c = heightM * Math.sin(psi) + 299.792458 / mhz / 2;
  return (c * Math.cos(psi) + Math.sqrt(c * c - (heightM * Math.sin(psi)) ** 2)) / Math.sin(psi) ** 2;
}

/** A grid square of 4 or more characters, or "lat, lon". */
export function parsePlace(text: string): LatLon | null {
  const t = text.trim();
  const g = t.length >= 4 ? fromGrid(t) : null;
  if (g) return g;
  const m = /^([+-]?\d+(?:\.\d+)?)\s*[, ]\s*([+-]?\d+(?:\.\d+)?)$/.exec(t);
  const [lat, lon] = m ? [Number(m[1]), Number(m[2])] : [NaN, NaN];
  return Math.abs(lat) <= 89.9 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}
