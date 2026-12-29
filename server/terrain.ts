// Ground heights along a path, from public elevation tiles. The tiles asked for depend only on the tile the station
// is in and the radius, never on the paths, because the set along the paths would give the station's position away.
import { PNG } from 'pngjs';
import { cached, isPng } from './cache.ts';
import { D, bearingDeg, destination, distanceKm, type LatLon } from '../shared/geo.ts';
import type { Listing, Profile } from '../shared/reach.ts';

const Z = 11;
const N = 2 ** Z;
const url = (x: number, y: number) => 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/' + Z + '/' + x + '/' + y + '.png';
const fetchTile = (x: number, y: number) => cached(url(x, y), { feed: 'AWS terrain tiles', ttl: 90 * 86400, binary: true, check: isPng });
/** Position in tiles, with fractions. */
const at = (p: LatLon) => ({ x: ((p.lon + 180) / 360) * N, y: ((1 - Math.asinh(Math.tan(p.lat * D)) / Math.PI) / 2) * N });
const latOf = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / N))) / D;

/** Every tile within km of any part of the station's tile, row by row. */
export function block(station: LatLon, km: number): [number, number][] {
  const t = at(station);
  const [tx, ty] = [Math.floor(t.x), Math.floor(t.y)];
  const out: [number, number][] = [];
  for (let y = 0; y < N; y++) {
    const dy = y > ty ? (latOf(ty + 1) - latOf(y)) * 111.2 : y < ty ? (latOf(y + 1) - latOf(ty)) * 111.2 : 0;
    if (dy > km) continue;
    // The narrower of the two rows, so that no tile in reach is left out.
    const width = (40030 / N) * Math.cos(Math.max(Math.abs(latOf(Math.min(y, ty))), Math.abs(latOf(Math.max(y, ty) + 1))) * D);
    const side = Math.min(N / 2 - 1, Math.floor(Math.sqrt(km * km - dy * dy) / width) + 1);
    for (let i = -side; i <= side; i++) out.push([(tx + i + N) % N, y]);
  }
  return out;
}

/** Fetches the whole block into the cache. Resolves how many tiles could not be had. */
export async function prepare(tiles: readonly [number, number][]): Promise<number> {
  let next = 0, missing = 0;
  const worker = async () => { while (next < tiles.length) { const [x, y] = tiles[next++]; await fetchTile(x, y).catch(() => { missing++; }); } };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return missing;
}

const MOST = 160;
const held = new Map<string, Promise<Float32Array>>();
function heights(x: number, y: number): Promise<Float32Array> {
  const k = x + '/' + y;
  let t = held.get(k);
  if (t) held.delete(k);
  else {
    t = fetchTile(x, y).then((e) => {
      const { data, width, height } = PNG.sync.read(Buffer.from(e.body, 'base64'));
      if (width !== 256 || height !== 256) throw new Error('A terrain tile has the wrong size');
      return Float32Array.from({ length: 65536 }, (_, i) => Math.max(0, data[i * 4] * 256 + data[i * 4 + 1] + data[i * 4 + 2] / 256 - 32768));
    });
    t.catch(() => held.delete(k));
  }
  held.set(k, t);
  if (held.size > MOST) held.delete(held.keys().next().value!);
  return t;
}
/** Ground heights at these points, m. Throws if a tile is missing: unknown ground must not become sea level. */
export async function ground(points: readonly LatLon[]): Promise<number[]> {
  const tiles = new Map<number, Float32Array>();
  const px = points.map((p) => { const t = at(p); return { x: t.x * 256 - 0.5, y: t.y * 256 - 0.5 }; });
  const tileOf = (x: number, y: number) => ((x >> 8) + N) % N + (y >> 8) * N;
  for (const { x, y } of px) for (const i of [Math.floor(x), Math.floor(x) + 1]) for (const j of [Math.floor(y), Math.floor(y) + 1]) {
    const k = tileOf(i, j);
    if (!tiles.has(k)) tiles.set(k, await heights(k % N, Math.floor(k / N)));
  }
  const h = (x: number, y: number) => tiles.get(tileOf(x, y))![(y & 255) * 256 + (x & 255)];
  return px.map(({ x, y }) => {
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [u, v] = [x - i, y - j];
    return (h(i, j) * (1 - u) + h(i + 1, j) * u) * (1 - v) + (h(i, j + 1) * (1 - u) + h(i + 1, j + 1) * u) * v;
  });
}
export async function profile(a: LatLon, b: LatLon): Promise<Profile> {
  const total = distanceKm(a, b);
  const n = Math.max(4, Math.ceil((total * 1000) / 60));
  const az = bearingDeg(a, b);
  const km = Array.from({ length: n + 1 }, (_, i) => (total * i) / n);
  return { km, m: await ground(km.map((d) => destination(a, az, d))) };
}
/** The highest ground within some metres of a point: listed positions often miss the hilltop. */
export async function highest(p: LatLon, withinM: number): Promise<LatLon> {
  const step = withinM / 5;
  const points = [p];
  for (let r = step; r <= withinM + 1; r += step) for (let k = 0; k < 16; k++) points.push(destination(p, k * 22.5, r / 1000));
  const h = await ground(points);
  return points[h.indexOf(Math.max(...h))];
}
const searchM = (l: Listing) => (l.place === 'rough' ? 1000 : 300);
/** The two places where a repeater may stand, with the ground on the way. */
export async function profilesTo(from: LatLon, l: Listing): Promise<Profile[]> {
  const top = await highest(l, searchM(l));
  // Under 250 m the formulas mean nothing, so such a point is left out.
  return Promise.all([l, top].filter((p) => distanceKm(from, p) >= 0.25).map((p) => profile(from, p)));
}
