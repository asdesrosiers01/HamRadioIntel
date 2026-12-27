// Lightning near the station, read from one image of NOAA nowCOAST strike density. The service gets only the
// rounded location; the distance from the exact station is measured here.
import { XMLParser } from 'fast-xml-parser';
import { PNG } from 'pngjs';
import { D, EARTH_KM, bearingDeg, clamp, distanceKm, wrapLon, type LatLon } from '../../../shared/geo.ts';
import { LAG, MILE, clock, where, type LightningReply, type Settings } from '../../../shared/features/hazards.ts';
import { KINDS, type Finding, type Rule, type Verdict } from '../../../shared/notices.ts';
import { fresh } from '../../cache.ts';
import { isConfigured, publicLocation, section, station } from '../../config.ts';

const OWS = 'https://nowcoast.noaa.gov/geoserver/observations/lightning_detection/ows?service=WMS&version=1.3.0';
const LAYER = 'ldn_lightning_strike_density';
const MIN = 60000;
const settings = () => section<Settings>('hazards');

// --- Time of the newest image -----------------------------------------------------------------------
function stepMs(iso: string): number {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso.trim());
  return m ? [86400000, 3600000, MIN, 1000].reduce((t, ms, i) => t + Number(m[i + 1] ?? 0) * ms, 0) : 0;
}
/** The newest time in a WMS time dimension, which is a list of times, of start/end/step, or both. NaN if there is none. */
export function newestTime(dimension: string): number {
  let newest = NaN;
  for (const part of dimension.split(',')) {
    const [a, b, step] = part.trim().split('/');
    const start = Date.parse(a);
    let t = start;
    if (b !== undefined) {
      const end = Date.parse(b);
      const ms = stepMs(step ?? '');
      t = ms && end >= start ? start + Math.floor((end - start) / ms) * ms : end;
    }
    if (Number.isFinite(t) && !(newest >= t)) newest = t;
  }
  return newest;
}
const list = (x: any): any[] => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]);
const xml = new XMLParser({ ignoreAttributes: false, parseTagValue: false });
export function frameTime(body: string): number {
  const find = (l: any): any => (l?.Name === LAYER ? l : list(l?.Layer).map(find).find(Boolean));
  const layer = list(xml.parse(body)?.WMS_Capabilities?.Capability?.Layer).map(find).find(Boolean);
  const time = list(layer?.Dimension).find((d) => d?.['@_name'] === 'time');
  const t = newestTime(String(time?.['#text'] ?? ''));
  if (!Number.isFinite(t)) throw new Error('the list of image times could not be read');
  return t;
}

// --- The image --------------------------------------------------------------------------------------
const EARTH_M = 6378137;
const HALF_WORLD = Math.PI * EARTH_M;
const mercY = (lat: number) => EARTH_M * Math.log(Math.tan(Math.PI / 4 + (lat * D) / 2));
/** A square on the web map, in its metres. */
export type Box = { x: number; y: number; half: number; size: number };
/** Covers this distance in every direction, at about 1 km of ground to a pixel. The map stretches towards the poles, so the side nearer the pole decides. */
export function boxFor(c: LatLon, km: number): Box {
  const lat = Math.abs(c.lat);
  return { x: c.lon * D * EARTH_M, y: mercY(c.lat), half: mercY(clamp(lat + km / (EARTH_KM * D), 0, 85)) - mercY(lat), size: Math.ceil(2 * km) };
}
/** Checks the size before decoding, so that a wrong image cannot fill the memory. */
export function readImage(base64: string, size: number): PNG {
  const b = Buffer.from(base64, 'base64');
  if (b.length < 33 || b.toString('latin1', 1, 4) !== 'PNG') throw new Error('the server did not send an image');
  if (b.readUInt32BE(16) !== size || b.readUInt32BE(20) !== size) throw new Error('the image has the wrong size');
  // An interlaced image is unpacked without any limit, and the service does not send them.
  if (b[28] !== 0) throw new Error('the image has a form that is not used here');
  let p: PNG;
  try { p = PNG.sync.read(b); } catch { throw new Error('the image is damaged'); }
  if (p.data.length !== size * size * 4) throw new Error('the image is damaged');
  // Lightning cannot fill the whole square. An image without clear pixels has another meaning.
  let clear = false;
  for (let i = 3; i < p.data.length && !clear; i += 4) clear = p.data[i] === 0;
  if (!clear) throw new Error('the image has no clear background');
  return p;
}
type Near = LatLon & { miles: number; bearing: number };
/** The coloured pixel nearest to this place, or null. */
export function nearest(p: PNG, box: Box, here: LatLon): Near | null {
  let best: LatLon | null = null;
  let km = Infinity;
  const px = (2 * box.half) / box.size;
  for (let j = 0; j < box.size; j++) {
    const lat = (2 * Math.atan(Math.exp((box.y + box.half - (j + 0.5) * px) / EARTH_M)) - Math.PI / 2) / D;
    for (let i = 0; i < box.size; i++) {
      if (!p.data[(j * box.size + i) * 4 + 3]) continue;
      const at = { lat, lon: wrapLon((box.x - box.half + (i + 0.5) * px) / EARTH_M / D) };
      const d = distanceKm(here, at);
      if (d < km) { km = d; best = at; }
    }
  }
  return best && { ...best, miles: km / MILE, bearing: bearingDeg(here, best) };
}

/** 110 E eastward to 0, and 25 S to 80 N. */
export const covered = (p: LatLon) => p.lat >= -25 && p.lat <= 80 && (wrapLon(p.lon) >= 110 || wrapLon(p.lon) <= 0);

// --- The check --------------------------------------------------------------------------------------
let last: { key: string; near: Near | null; checkedAt: number } | null = null;
let lastFrame: number | null = null;

export async function checkLightning(now = Date.now()): Promise<Omit<LightningReply, 'near'> & { near: Near | null }> {
  const { miles, maxFrameMinutes } = settings();
  const here = station();
  const key = [here.lat, here.lon, miles].join();
  const frame = async () => {
    const r = await fresh(OWS + '&request=GetCapabilities', { feed: 'NOAA lightning times', ttl: 300, timeout: 20000, check: frameTime });
    return { time: lastFrame = frameTime(r.body), stale: r.stale };
  };
  const off = !isConfigured() ? 'Enter your station under Setup first' : !covered(here) ? 'Outside the coverage of the lightning data' : '';
  if (off) {
    // The map can still show the layer.
    const f = await frame().catch(() => ({ time: lastFrame, stale: true }));
    return { state: 'off', reason: off, time: f.time, near: null, checkedAt: null, stale: f.stale };
  }
  try {
    const f = await frame();
    const old = Math.round((now - f.time) / MIN);
    if (now - f.time > maxFrameMinutes * MIN) throw new Error('the newest image is ' + old + ' minutes old');
    if (old < -5) throw new Error('the newest image is dated in the future; check the clock of this computer');
    // 15 km more than asked, because the location sent is rounded.
    const box = boxFor(publicLocation(), miles * MILE + 15);
    // At the date line, the part beyond the edge of the map is asked for on its other side.
    const boxes = [box, ...(box.x + box.half > HALF_WORLD ? [{ ...box, x: box.x - 2 * HALF_WORLD }] : box.x - box.half < -HALF_WORLD ? [{ ...box, x: box.x + 2 * HALF_WORLD }] : [])];
    const got = await Promise.all(boxes.map(async (b) => {
      const bbox = [b.x - b.half, b.y - b.half, b.x + b.half, b.y + b.half].map((v) => v.toFixed(1)).join();
      const r = await fresh(OWS + '&request=GetMap&layers=' + LAYER + '&styles=&crs=EPSG:3857&bbox=' + bbox + '&width=' + b.size + '&height=' + b.size + '&format=image/png&transparent=true&time=' + new Date(f.time).toISOString(),
        { feed: 'NOAA lightning image', ttl: 900, binary: true, disk: false, timeout: 20000, check: (body) => { readImage(body, b.size); } });
      return { near: nearest(readImage(r.body, b.size), b, here), stale: r.stale };
    }));
    const near = got.flatMap((g) => (g.near && g.near.miles <= miles ? [g.near] : [])).sort((a, b) => a.miles - b.miles)[0] ?? null;
    last = { key, near, checkedAt: now };
    return { state: 'ok', reason: '', time: f.time, near, checkedAt: now, stale: f.stale || got.some((g) => g.stale) };
  } catch (e: any) {
    const l = last?.key === key ? last : null;
    return { state: 'unknown', reason: e?.message || String(e), time: lastFrame, near: l?.near ?? null, checkedAt: l?.checkedAt ?? null, stale: true };
  }
}
export async function lightning(): Promise<LightningReply> {
  const r = await checkLightning();
  // Not rounded, so that the panel and the alert give the same number.
  return { ...r, near: r.near && { miles: r.near.miles, bearing: r.near.bearing } };
}

export function findings(near: Near | null, time: number, s: Pick<Settings, 'miles' | 'closeMiles' | 'clearMinutes'>, now: number): Finding[] {
  if (!near || near.miles > s.miles) return [];
  const close = near.miles <= s.closeMiles;
  return [{
    key: 'near', rank: close ? 2 : 1, level: 'urgent', title: 'Lightning ' + where(near), body: 'Lightning ' + where(near) + ' at ' + clock(time, now) + '. ' + LAG,
    why: 'Lightning was seen inside your limit of ' + (close ? s.closeMiles : s.miles) + ' miles.', source: 'NOAA nowCOAST / NWS Ocean Prediction Center',
    // The engine ends the alert after the clearing time. This is later, so that a gap in the data cannot end it early.
    observedAt: time, expiresAt: now + s.clearMinutes * MIN + 24 * 60 * MIN, lat: near.lat, lon: near.lon,
  }];
}
export const rule: Rule = {
  kind: 'lightning', name: KINDS.lightning.name, everySec: 900,
  on: () => settings().lightningOn,
  clearMinutes: () => settings().clearMinutes,
  async check(now): Promise<Verdict> {
    const r = await checkLightning(now);
    return r.state === 'ok' ? { state: 'ok', findings: findings(r.near, r.time!, settings(), now) } : { state: r.state, reason: r.reason };
  },
};
