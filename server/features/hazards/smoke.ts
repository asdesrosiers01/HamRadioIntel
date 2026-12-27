// Smoke: the forecast of the National Weather Service, and what analysts at NOAA see from satellites.
import { XMLParser } from 'fast-xml-parser';
import type { HmsReply, SmokeReply } from '../../../shared/features/hazards.ts';
import { fresh, freshJson } from '../../cache.ts';

const HOUR = 3600000;
const DAY = 24 * HOUR;

// --- Forecast ---------------------------------------------------------------------------------------
const NDGD = 'https://mapservices.weather.noaa.gov/raster/rest/services/air_quality/ndgd_smoke_sfc_1hr_avg_time/ImageServer';
type Frame = { from: number; to: number; issued: number; area: string };
export function readFrames(data: any): Frame[] {
  // The service reports its own errors with status 200.
  if (!Array.isArray(data?.features)) throw new Error('the list of forecast times could not be read');
  const out: Frame[] = data.features.map((f: any) => f?.attributes ?? {}).map((a: any) => ({ from: a.idp_validtime, to: a.idp_validendtime, issued: a.idp_issueddate, area: String(a.idp_subset ?? '') }))
    .filter((f: Frame) => [f.from, f.to, f.issued].every((v) => typeof v === 'number' && Number.isFinite(v)));
  if (!out.length) throw new Error('the list of forecast times is empty or has changed');
  return out;
}
/** The frame of this hour. A frame lasts an hour; asking for its middle leaves no doubt which one is meant. */
export function pickFrame(all: readonly Frame[], now: number): Omit<SmokeReply, 'stale'> {
  const middle = (f: Frame) => (f.from + Math.max(f.to, f.from)) / 2;
  const near = [...all].sort((a, b) => Math.abs(middle(a) - now) - Math.abs(middle(b) - now))[0];
  if (!near || Math.abs(middle(near) - now) > HOUR) throw new Error(all.some((f) => f.from > now) ? 'The smoke forecast does not cover the present time' : 'The smoke forecast has run out');
  const time = middle(near);
  const same = all.filter((f) => f.from <= time && f.to >= time);
  const areas = new Set(same.map((f) => f.area));
  return {
    time, issued: Math.min(...same.map((f) => f.issued)), frames: new Set(all.map((f) => f.from)).size,
    missing: [...new Set(all.map((f) => f.area))].filter((a) => !areas.has(a)),
  };
}
export async function smoke(): Promise<SmokeReply> {
  const r = await freshJson(NDGD + '/query?where=1%3D1&outFields=idp_validtime,idp_validendtime,idp_issueddate,idp_subset&returnGeometry=false&f=json',
    { feed: 'NWS smoke forecast', ttl: 1800, check: (b) => { readFrames(JSON.parse(b)); } });
  return { ...pickFrame(readFrames(r.data), Date.now()), stale: r.stale };
}

// --- Seen by satellite ------------------------------------------------------------------------------
const xml = new XMLParser({ parseTagValue: false, ignoreAttributes: true });
const list = (x: any): any[] => (x === undefined || x === null || x === '' ? [] : Array.isArray(x) ? x : [x]);
/** '2026358 1300UTC' is a year, a day of that year, and a time. */
export function dayOfYear(s: string): number | null {
  const m = /^\s*(\d{4})(\d{3})\s+(\d{1,2})(\d{2})\s*UTC/.exec(s);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 366 || Number(m[3]) > 23 || Number(m[4]) > 59) return null;
  return Date.UTC(Number(m[1]), 0, Number(m[2]), Number(m[3]), Number(m[4]));
}
const ring = (r: any): [number, number][] | null => {
  const pts = String(r?.LinearRing?.coordinates ?? '').trim().split(/\s+/).map((c) => c.split(',').slice(0, 2).map(Number) as [number, number]);
  return pts.length >= 4 && pts.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 360 && Math.abs(y) <= 90) ? pts : null;
};
const DENSITY = ['Light', 'Medium', 'Heavy'];
export function readKml(body: string): any[] {
  if (!/<kml[\s>]/.test(body) || !/<\/kml>\s*$/.test(body)) throw new Error('the smoke file is damaged or is not a map file');
  const marks: any[] = [];
  const walk = (n: any) => { for (const x of list(n)) { marks.push(...list(x?.Placemark)); walk(x?.Document); walk(x?.Folder); } };
  walk(xml.parse(body)?.kml);
  const out = marks.flatMap((m) => {
    const text = String(m?.description ?? '');
    const part = (name: string) => new RegExp(name + ':\\s*([^<]*)', 'i').exec(text)?.[1].trim() ?? '';
    const density = DENSITY.find((d) => d.toLowerCase() === part('Density').toLowerCase());
    const [start, end] = [dayOfYear(part('Start Time')), dayOfYear(part('End Time'))];
    if (!density || start === null || end === null) return [];
    return [...list(m.Polygon), ...list(m.MultiGeometry?.Polygon)].flatMap((p) => {
      const outer = ring(p?.outerBoundaryIs);
      if (!outer) return [];
      const holes = list(p.innerBoundaryIs).map(ring).filter((r) => r !== null);
      return [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [outer, ...holes] }, properties: { density, start, end, satellite: part('Satellite') } }];
    });
  });
  if (marks.length && !out.length) throw new Error('the smoke file has a new form that is not understood');
  return out;
}
const HMS = 'https://satepsanone.nesdis.noaa.gov/pub/FIRE/web/HMS/Smoke_Polygons/KML/';
export async function hms(now = Date.now()): Promise<HmsReply> {
  const read = async (t: number) => {
    const day = new Date(t).toISOString().slice(0, 10);
    const [y, m, d] = day.split('-');
    const r = await fresh(HMS + y + '/' + m + '/hms_smoke' + y + m + d + '.kml', { feed: 'NOAA satellite smoke', ttl: 3600, disk: false, accept: [404], check: (b) => { readKml(b); } });
    return r.status === 404 ? null : { day, features: readKml(r.body), stale: r.stale };
  };
  // Yesterday's file is finished today, so both are needed. Today's may not be there yet, which is no fault.
  const got = await Promise.allSettled([read(now - DAY), read(now)]);
  const files = got.flatMap((g) => (g.status === 'fulfilled' && g.value ? [g.value] : []));
  const failed = got.find((g) => g.status === 'rejected');
  if (!files.length) throw failed ? failed.reason : new Error('No satellite smoke map was found for today or yesterday');
  // Heavy smoke is drawn last, so it stays on top.
  const features = files.flatMap((f) => f.features).sort((a, b) => DENSITY.indexOf(a.properties.density) - DENSITY.indexOf(b.properties.density));
  return { features, day: files.at(-1)!.day, stale: !!failed || files.some((f) => f.stale) };
}
