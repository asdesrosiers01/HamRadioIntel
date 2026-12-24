// Geodesy, Maidenhead grid and low-precision sun/moon ephemerides.
export type LatLon = { lat: number; lon: number };

export const D = Math.PI / 180;
export const EARTH_KM = 6371;
export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const wrapLon = (l: number) => ((((l + 180) % 360) + 360) % 360) - 180;

export function distanceKm(a: LatLon, b: LatLon): number {
  const s =
    Math.sin(((b.lat - a.lat) * D) / 2) ** 2 +
    Math.cos(a.lat * D) * Math.cos(b.lat * D) * Math.sin(((b.lon - a.lon) * D) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function bearingDeg(a: LatLon, b: LatLon): number {
  const dl = (b.lon - a.lon) * D;
  const y = Math.sin(dl) * Math.cos(b.lat * D);
  const x = Math.cos(a.lat * D) * Math.sin(b.lat * D) - Math.sin(a.lat * D) * Math.cos(b.lat * D) * Math.cos(dl);
  return (Math.atan2(y, x) / D + 360) % 360;
}

export function destination(a: LatLon, bearing: number, km: number): LatLon {
  const d = km / EARTH_KM;
  const b = bearing * D;
  const lat = Math.asin(Math.sin(a.lat * D) * Math.cos(d) + Math.cos(a.lat * D) * Math.sin(d) * Math.cos(b));
  const lon =
    a.lon * D + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(a.lat * D), Math.cos(d) - Math.sin(a.lat * D) * Math.sin(lat));
  return { lat: lat / D, lon: wrapLon(lon / D) };
}

/** Points along the great circle, with longitudes unwrapped so lines never jump across the map. */
export function greatCircle(a: LatLon, b: LatLon, steps = 64): [number, number][] {
  const total = distanceKm(a, b);
  const out: [number, number][] = [];
  if (total < 1) return [[a.lon, a.lat], [b.lon, b.lat]];
  const brg = bearingDeg(a, b);
  for (let i = 0; i <= steps; i++) {
    const p = destination(a, brg, (total * i) / steps);
    out.push([p.lon, p.lat]);
  }
  return unwrap(out);
}

export function unwrap(line: [number, number][]): [number, number][] {
  for (let i = 1; i < line.length; i++) {
    while (line[i][0] - line[i - 1][0] > 180) line[i][0] -= 360;
    while (line[i][0] - line[i - 1][0] < -180) line[i][0] += 360;
  }
  return line;
}

export function circle(c: LatLon, km: number, steps = 96): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const p = destination(c, (i * 360) / steps, km);
    out.push([p.lon, p.lat]);
  }
  return unwrap(out);
}

export function toGrid(lat: number, lon: number, len = 6): string {
  let x = clamp(wrapLon(lon) + 180, 0, 359.99999);
  let y = clamp(lat + 90, 0, 179.99999);
  let s = String.fromCharCode(65 + Math.floor(x / 20)) + String.fromCharCode(65 + Math.floor(y / 10));
  x %= 20;
  y %= 10;
  if (len >= 4) s += String(Math.floor(x / 2)) + String(Math.floor(y));
  x %= 2;
  y %= 1;
  if (len >= 6) s += String.fromCharCode(97 + Math.floor(x * 12)) + String.fromCharCode(97 + Math.floor(y * 24));
  return s;
}

/** Centre of a 2-, 4-, 6- or 8-character locator, or null if it is not one. */
export function fromGrid(g: string | undefined | null): LatLon | null {
  const m = /^([A-R])([A-R])(?:(\d)(\d)(?:([A-X])([A-X])(?:(\d)(\d))?)?)?$/i.exec((g ?? '').trim());
  if (!m) return null;
  const up = (s: string) => s.toUpperCase().charCodeAt(0) - 65;
  let lon = up(m[1]) * 20 - 180;
  let lat = up(m[2]) * 10 - 90;
  let w = 20;
  let h = 10;
  if (m[3]) { lon += Number(m[3]) * 2; lat += Number(m[4]); w = 2; h = 1; }
  if (m[5]) { lon += up(m[5]) / 12; lat += up(m[6]) / 24; w = 1 / 12; h = 1 / 24; }
  if (m[7]) { lon += Number(m[7]) / 120; lat += Number(m[8]) / 240; w = 1 / 120; h = 1 / 240; }
  return { lat: lat + h / 2, lon: lon + w / 2 };
}

const days = (t: number) => t / 86400000 + 2440587.5 - 2451545;
const gmstDeg = (d: number) => (((280.46061837 + 360.98564736629 * d) % 360) + 360) % 360;

/** Point where the sun is overhead (about 0.02 degree accuracy). */
export function subsolar(t: number): LatLon {
  const d = days(t);
  const g = (357.529 + 0.98560028 * d) * D;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D;
  const e = (23.439 - 0.00000036 * d) * D;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) / D;
  return { lat: Math.asin(Math.sin(e) * Math.sin(L)) / D, lon: wrapLon(ra - gmstDeg(d)) };
}

/** Point where the moon is overhead (about 0.3 degree), its distance and lit fraction. */
export function sublunar(t: number): LatLon & { distanceKm: number; illumination: number; waxing: boolean } {
  const T = days(t) / 36525;
  const s = (x: number) => Math.sin(x * D);
  const c = (x: number) => Math.cos(x * D);
  const L = 218.32 + 481267.881 * T + 6.29 * s(135 + 477198.87 * T) - 1.27 * s(259.3 - 413335.36 * T) +
    0.66 * s(235.7 + 890534.22 * T) + 0.21 * s(269.9 + 954397.74 * T) - 0.19 * s(357.5 + 35999.05 * T) - 0.11 * s(186.5 + 966404.03 * T);
  const B = 5.13 * s(93.3 + 483202.02 * T) + 0.28 * s(228.2 + 960400.89 * T) - 0.28 * s(318.3 + 6003.15 * T) - 0.17 * s(217.6 - 407332.21 * T);
  const P = 0.9508 + 0.0518 * c(135 + 477198.87 * T) + 0.0095 * c(259.3 - 413335.36 * T) + 0.0078 * c(235.7 + 890534.22 * T) + 0.0028 * c(269.9 + 954397.74 * T);
  const e = 23.439 - 0.013 * T;
  const x = c(B) * c(L);
  const y = c(e) * c(B) * s(L) - s(e) * s(B);
  const z = s(e) * c(B) * s(L) + c(e) * s(B);
  const pos = { lat: Math.asin(z) / D, lon: wrapLon(Math.atan2(y, x) / D - gmstDeg(days(t))) };
  const sun = subsolar(t);
  const elong = distanceKm(sun, pos) / EARTH_KM;
  return { ...pos, distanceKm: 6378.14 / s(P), illumination: (1 - Math.cos(elong)) / 2, waxing: wrapLon(sun.lon - pos.lon) < 0 };
}

/** Elevation of a body above the horizon, given the point it is overhead. */
export function altitudeDeg(p: LatLon, sub: LatLon): number {
  return Math.asin(clamp(
    Math.sin(p.lat * D) * Math.sin(sub.lat * D) + Math.cos(p.lat * D) * Math.cos(sub.lat * D) * Math.cos((p.lon - sub.lon) * D), -1, 1)) / D;
}

/** Next time (ms) the sun crosses the horizon, scanning minute by minute. */
export function nextSunEvent(p: LatLon, from: number): { type: 'sunrise' | 'sunset'; time: number } | null {
  let prev = altitudeDeg(p, subsolar(from)) > -0.833;
  for (let i = 1; i <= 1440; i++) {
    const t = from + i * 60000;
    const up = altitudeDeg(p, subsolar(t)) > -0.833;
    if (up !== prev) return { type: up ? 'sunrise' : 'sunset', time: t };
    prev = up;
  }
  return null;
}

/** Centred-dipole geomagnetic latitude. */
export function geomagneticLat(p: LatLon): number {
  return altitudeDeg(p, { lat: 80.8, lon: -72.7 });
}
