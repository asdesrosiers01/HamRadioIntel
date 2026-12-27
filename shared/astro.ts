// Moonbounce and meteor shower arithmetic. Pure: the time is always passed in, in ms.
// Methods: ARRL Handbook (moonbounce chapter), ITU-R P.843 (meteor-burst) and the IMO Handbook.
import { D, altitudeDeg, bearingDeg, clamp, destination, distanceKm, fromGrid, sublunar, subsolar, wrapLon, type LatLon } from './geo.ts';

const MINUTE = 60000;
const DAY = 86400000;
const C_KMS = 299792.458;
/** The Earth radius that sublunar() uses. */
const EQUATOR_KM = 6378.14;
const mod360 = (x: number) => ((x % 360) + 360) % 360;
const days = (t: number) => t / DAY + 2440587.5 - 2451545;
const siderealDeg = (t: number) => mod360(280.46061837 + 360.98564736629 * days(t));

/** Centre of a grid square of 4, 6 or 8 characters. Two characters cover too much ground to be useful. */
export const gridPlace = (g: unknown): LatLon | null => (typeof g === 'string' && g.trim().length >= 4 ? fromGrid(g) : null);
export const BAD_GRID = 'Enter a grid square such as AA00';

// --- Moon -------------------------------------------------------------------------------------------
type Moon = LatLon & { distanceKm: number };
const elevationOf = (p: LatLon, m: Moon) => {
  const h = altitudeDeg(p, m) * D;
  return Math.atan2(Math.sin(h) - EQUATOR_KM / m.distanceKm, Math.cos(h)) / D;
};
/** Elevation seen from the ground. Refraction and terrain are ignored. */
export const moonElevation = (p: LatLon, t: number) => elevationOf(p, sublunar(t));

export type MoonWindow = {
  start: number; end: number;
  /** Highest elevation at the first station, and at the second if there is one. */
  max: number[];
  /** Still open where the search stopped, so the real end is later. */
  cut: boolean;
};
/** Windows that start within the hours given. seen tells whether each station has the moon high enough at any time. */
export function moonPlan(a: LatLon, b: LatLon | null, from: number, hours: number, minEl: number): { windows: MoonWindow[]; seen: boolean[] } {
  const sites = b ? [a, b] : [a];
  const seen = sites.map(() => false);
  const windows: MoonWindow[] = [];
  let open: MoonWindow | null = null;
  // A window that is open at the end is followed for one more day.
  for (let i = 0; i < hours * 60 || (open && i < (hours + 24) * 60); i++) {
    const t = from + i * MINUTE;
    const m = sublunar(t);
    const el = sites.map((p) => elevationOf(p, m));
    el.forEach((e, k) => { if (e >= minEl && i < hours * 60) seen[k] = true; });
    if (el.every((e) => e >= minEl)) {
      if (!open) windows.push(open = { start: t, end: t, max: el, cut: true });
      open.max = open.max.map((x, k) => Math.max(x, el[k]));
      open.end = t + MINUTE;
    } else if (open) { open.end = t; open.cut = false; open = null; }
  }
  return { windows, seen };
}
export const moonWindows = (a: LatLon, b: LatLon | null, from: number, hours: number, minEl: number) => moonPlan(a, b, from, hours, minEl).windows;
/** Why there is no window in the next 7 days. */
export function noWindowText(seen: boolean[], minEl: number): string {
  const never = (where: string) => 'The moon does not reach ' + minEl + '° ' + where + ' in the next 7 days.';
  return !seen[0] ? never('at your station') : seen[1] === false ? never('at the partner') : 'The moon is not up at both stations in the next 7 days.';
}

/** Loss of a moon echo between two isotropic antennas, in dB. */
export function pathLossDb(mhz: number, km: number): number {
  const wave = (C_KMS * 1000) / (mhz * 1e6);
  return -10 * Math.log10((0.065 * 1.738e6 ** 2 * wave ** 2) / (64 * Math.PI ** 2 * (km * 1000) ** 4));
}
/** Extra echo loss compared with the moon at its closest, in dB. */
export const distanceLossDb = (km: number) => 40 * Math.log10(km / 356903);
export const echoSeconds = (km: number) => (2 * km) / C_KMS;
/** Distance from a place on the ground to the moon. */
const rangeKm = (p: LatLon, t: number) => {
  const m = sublunar(t);
  return Math.sqrt(m.distanceKm ** 2 + EQUATOR_KM ** 2 - 2 * m.distanceKm * EQUATOR_KM * Math.sin(altitudeDeg(p, m) * D));
};
/** Approximate Doppler shift from a to the moon to b. Use the same station twice for its own echo. Good up to 450 MHz. */
export function dopplerHz(a: LatLon, b: LatLon, t: number, mhz: number): number {
  const rate = (p: LatLon) => (rangeKm(p, t + 30000) - rangeKm(p, t - 30000)) / 60;
  return (-(rate(a) + rate(b)) * mhz * 1e6) / C_KMS;
}

export const galacticLat = (ra: number, dec: number) =>
  Math.asin(clamp(Math.sin(dec * D) * Math.sin(27.12825 * D) + Math.cos(dec * D) * Math.cos(27.12825 * D) * Math.cos((ra - 192.85948) * D), -1, 1)) / D;
/** True near the bright part of the Milky Way. It is crossed on the other side of the sky too, where the noise is low. */
export const noisySky = (ra: number, dec: number, galacticDeg: number) =>
  altitudeDeg({ lat: dec, lon: ra }, { lat: -28, lon: 270 }) >= 60 && Math.abs(galacticLat(ra, dec)) < galacticDeg;
export function skyNoiseHigh(t: number, galacticDeg: number): boolean {
  const m = sublunar(t);
  return noisySky(mod360(siderealDeg(t) + m.lon), m.lat, galacticDeg);
}
export const sunClose = (t: number, sunDeg: number) => 90 - altitudeDeg(subsolar(t), sublunar(t)) < sunDeg;
export const NOISY_SKY = 'High sky noise on VHF';
export const NEAR_SUN = 'Moon close to the sun: more noise';

// --- Meteor showers ---------------------------------------------------------------------------------
/** lon: solar longitude of the peak. from and to: first and last day, as month and day. */
export type Shower = { name: string; lon: number; ra: number; dec: number; kms: number; zhr: number; from: [number, number]; to: [number, number]; dateOnly?: boolean };
/**
 * Ten rows of Table 5 of the 2027 Meteor Shower Calendar of the International Meteor Organization (IMO),
 * https://www.imo.net/files/meteor-shower/cal2027.pdf. Used under https://www.imo.net/about/using-imo-data/.
 * The MIT licence of this program does not cover this table.
 */
export const SHOWERS: readonly Shower[] = [
  { name: 'Quadrantids', lon: 283.15, ra: 230, dec: 49, kms: 41, zhr: 80, from: [12, 28], to: [1, 12] },
  { name: 'April Lyrids', lon: 32.32, ra: 271, dec: 34, kms: 49, zhr: 18, from: [4, 14], to: [4, 30] },
  { name: 'eta Aquariids', lon: 45.5, ra: 338, dec: -1, kms: 66, zhr: 50, from: [4, 19], to: [5, 28], dateOnly: true },
  { name: 'Daytime Arietids', lon: 76.7, ra: 43, dec: 24, kms: 38, zhr: 30, from: [5, 14], to: [6, 24] },
  { name: 'Southern delta Aquariids', lon: 128, ra: 340, dec: -16, kms: 41, zhr: 25, from: [7, 12], to: [8, 23], dateOnly: true },
  { name: 'Perseids', lon: 140, ra: 48, dec: 58, kms: 59, zhr: 110, from: [7, 17], to: [8, 24] },
  { name: 'Orionids', lon: 208, ra: 95, dec: 16, kms: 66, zhr: 20, from: [10, 2], to: [11, 7], dateOnly: true },
  { name: 'Leonids', lon: 235.27, ra: 152, dec: 22, kms: 71, zhr: 15, from: [11, 6], to: [11, 30] },
  { name: 'Geminids', lon: 262.2, ra: 112, dec: 33, kms: 35, zhr: 150, from: [12, 4], to: [12, 20] },
  { name: 'Ursids', lon: 270.7, ra: 217, dec: 76, kms: 33, zhr: 10, from: [12, 17], to: [12, 26] },
];
export const IMO_CREDIT = 'Source: International Meteor Organization (IMO) - www.imo.net';

/** Ecliptic longitude of the sun for the equinox of J2000, which shower tables use. */
export function solarLongitude(t: number): number {
  const d = days(t);
  const g = (357.529 + 0.98560028 * d) * D;
  return mod360(280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g) - 0.0000382 * d);
}
/** When the sun reaches the peak longitude of a shower in this calendar year. */
export function peakTime(s: Shower, year: number): number {
  const jan1 = Date.UTC(year, 0, 1);
  let t = jan1 + (mod360(s.lon - solarLongitude(jan1)) / 0.98565) * DAY;
  for (let i = 0; i < 6; i++) t += (wrapLon(s.lon - solarLongitude(t)) / 0.98565) * DAY;
  return t;
}
export type Season = { shower: Shower; start: number; end: number; peak: number };
/** The season that starts in this year. One can cross New Year. */
function season(s: Shower, year: number): Season {
  const last = s.to[0] < s.from[0] ? year + 1 : year;
  const start = Date.UTC(year, s.from[0] - 1, s.from[1]);
  return { shower: s, start, end: Date.UTC(last, s.to[0] - 1, s.to[1] + 1), peak: peakTime(s, s.lon > 280 ? last : year) };
}
/** The season of each shower that is running or comes next. */
const seasons = (t: number): Season[] => {
  const y = new Date(t).getUTCFullYear();
  return SHOWERS.map((s) => [y - 1, y, y + 1].map((n) => season(s, n)).find((x) => x.end > t)).filter((x) => x !== undefined);
};
export function showersAt(t: number, upcomingDays: number): { active: Season[]; soon: Season[]; next: Season | null } {
  const all = seasons(t).sort((a, b) => a.peak - b.peak);
  const active = all.filter((x) => x.start <= t);
  const later = all.filter((x) => x.start > t);
  return { active, soon: later.filter((x) => x.peak <= t + upcomingDays * DAY), next: later.find((x) => x.peak > t + upcomingDays * DAY) ?? null };
}
export const nearPeak = (x: Season, t: number, withinDays: number) => Math.abs(t - x.peak) <= withinDays * DAY;
/** Remarks on one season. */
export function seasonNotes(x: Season): string[] {
  if (new Date(x.peak).getUTCFullYear() !== 2027) return ['Calculated by this program from the 2027 calendar'];
  return x.shower.name === 'Leonids' ? ['Possible extra activity Nov 17 about 22 UT and Nov 20 about 04 UT'] : [];
}
/** Elevation and direction of the point the meteors seem to come from. */
export function radiant(p: LatLon, s: Shower, t: number): { el: number; az: number } {
  const over = { lat: s.dec, lon: wrapLon(s.ra - siderealDeg(t)) };
  return { el: altitudeDeg(p, over), az: bearingDeg(p, over) };
}
export const midpoint = (a: LatLon, b: LatLon): LatLon => destination(a, bearingDeg(a, b), distanceKm(a, b) / 2);
