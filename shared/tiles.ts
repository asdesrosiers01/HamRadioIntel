// Which map tiles an area needs. Pure arithmetic, used by the server for the download and by the page for the forecast.

export const MIN_ZOOM = 6;
export const MAX_ZOOM = 14;
/** OpenFreeMap allows 3,000 tiles and 50 MB for each download. These stay below, with room for repeated requests. */
export const MAX_TILES = 2700;
export const RADII = [50, 100, 200, 300] as const;
export type Area = { lat: number; lon: number; radiusKm: number };
/** Tiles of one zoom: n columns from x0, which go on at 0 past the 180th meridian, and the rows y0 to y1. */
export type Range = { z: number; x0: number; n: number; y0: number; y1: number };

const KM = 111.195;
const TOP = 85.0511;
const rad = Math.PI / 180;
/** Outside services learn a place only to 0.1 degree, about 10 km. */
export const roundPlace = (deg: number) => Math.round(deg * 10) / 10 + 0;
function edges(a: Area) {
  const dLon = a.radiusKm / (KM * Math.cos(a.lat * rad));
  const dLat = a.radiusKm / KM;
  return { n: Math.min(TOP, a.lat + dLat), s: Math.max(-TOP, a.lat - dLat), w: a.lon - dLon, e: a.lon + dLon };
}
export function rangeOf(area: Area, z: number): Range {
  const b = edges(area);
  const size = 2 ** z;
  const col = (lon: number) => Math.floor(((lon + 180) / 360) * size);
  const row = (lat: number) => Math.min(size - 1, Math.max(0, Math.floor(((1 - Math.asinh(Math.tan(lat * rad)) / Math.PI) / 2) * size)));
  const first = col(b.w);
  return { z, x0: ((first % size) + size) % size, n: Math.min(size, col(b.e) - first + 1), y0: row(b.n), y1: row(b.s) };
}
export const countOf = (r: Range) => r.n * (r.y1 - r.y0 + 1);
/** Whole zoom levels from 6 up, as many as fit. The centre is rounded first. */
export function planOf(at: Area): { area: Area; ranges: Range[]; planZoom: number; total: number } {
  const area = { lat: roundPlace(at.lat), lon: roundPlace(at.lon), radiusKm: at.radiusKm };
  const ranges: Range[] = [];
  let total = 0;
  for (let z = MIN_ZOOM; z <= MAX_ZOOM; z++) {
    const r = rangeOf(area, z);
    if (total + countOf(r) > MAX_TILES) break;
    ranges.push(r);
    total += countOf(r);
  }
  return { area, ranges, planZoom: ranges.at(-1)!.z, total };
}
/** Every tile of a range, spread over the area, so that the first ones say how large the rest will be. */
export function tilesOf(r: Range): { x: number; y: number }[] {
  const size = 2 ** r.z;
  const all = Array.from({ length: countOf(r) }, (_, i) => ({ x: (r.x0 + (i % r.n)) % size, y: r.y0 + Math.floor(i / r.n) }));
  const step = Math.max(1, Math.floor(Math.sqrt(all.length)) - 1);
  return Array.from({ length: step }, (_, k) => all.filter((_, i) => i % step === k)).flat();
}
export const covers = (area: Area, z: number, x: number, y: number) => {
  const r = rangeOf(area, z);
  const size = 2 ** z;
  return x >= 0 && x < size && (x - r.x0 + size) % size < r.n && y >= r.y0 && y <= r.y1;
};
/** One box of west, south, east and north, or two where the area crosses the 180th meridian. */
export function boundsOf(area: Area): [number, number, number, number][] {
  const { n, s, w, e } = edges(area);
  if (e - w >= 360) return [[-180, s, 180, n]];
  if (w < -180) return [[w + 360, s, 180, n], [-180, s, e, n]];
  if (e > 180) return [[w, s, 180, n], [-180, s, e - 360, n]];
  return [[w, s, e, n]];
}
