// Satellite heat spots from NASA FIRMS. A heat spot can be a fire, but also a gas flare, a factory or hot ground.
import type { HeatReply, HeatSpot, Settings } from '../../../shared/features/hazards.ts';
import { fresh } from '../../cache.ts';
import { section } from '../../config.ts';

const FILE = 'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_USA_contiguous_and_Hawaii_24h.csv';
const HOUR = 3600000;
const COLUMNS = ['latitude', 'longitude', 'acq_date', 'acq_time', 'confidence', 'frp', 'daynight'];

/** acq_time is HHMM and may lack leading zeros: 45 is 00:45. */
export function passTime(date: string, hhmm: string): number {
  const t = hhmm.trim().padStart(4, '0');
  return /^\d{4}-\d\d-\d\d$/.test(date.trim()) && /^([01]\d|2[0-3])[0-5]\d$/.test(t) ? Date.parse(date.trim() + 'T' + t.slice(0, 2) + ':' + t.slice(2) + ':00Z') : NaN;
}
export function readHeat(csv: string): HeatSpot[] {
  const [head, ...rows] = csv.trim().split(/\r?\n/);
  const names = head.split(',').map((n) => n.trim());
  const at = COLUMNS.map((c) => names.indexOf(c));
  if (at.includes(-1)) throw new Error('the file of heat spots has a new form that is not understood');
  const out = rows.flatMap((row): HeatSpot[] => {
    const v = row.split(',');
    const [lat, lon, date, time, confidence, frp, daynight] = at.map((i) => v[i]?.trim() ?? '');
    const s = { lat: lat ? Number(lat) : NaN, lon: lon ? Number(lon) : NaN, time: passTime(date, time), confidence, mw: frp && Number.isFinite(Number(frp)) ? Number(frp) : null, daylight: daynight === 'D' };
    return v.length === names.length && Math.abs(s.lat) <= 90 && Math.abs(s.lon) <= 180 && Number.isFinite(s.time) ? [s] : [];
  });
  // The whole country always has some, so an empty file is a fault and must not look like "no heat".
  if (!out.length) throw new Error('the file of heat spots is empty or damaged');
  return out;
}
export function recent(all: readonly HeatSpot[], hours: number, now: number): Omit<HeatReply, 'stale'> {
  const newest = all.reduce((t, s) => Math.max(t, s.time), 0);
  if (now - newest > hours * HOUR) throw new Error('The newest satellite heat spots are ' + Math.round((now - newest) / HOUR) + ' hours old');
  return { spots: all.filter((s) => now - s.time <= hours * HOUR), newest };
}
export async function heat(): Promise<HeatReply> {
  const r = await fresh(FILE, { feed: 'NASA heat spots', ttl: 3600, timeout: 60000, check: (b) => { readHeat(b); } });
  return { ...recent(readHeat(r.body), section<Settings>('hazards').heatHours, Date.now()), stale: r.stale };
}
