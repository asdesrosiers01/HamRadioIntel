import type { Request } from 'express';
import { HttpError, type ServerFeature } from '../../core/feature.ts';
import { isConfigured, section, station } from '../../config.ts';
import { ionosphere } from '../../feeds/space.ts';
import { basisOk } from '../../propagation.ts';
import { HF_BANDS } from '../../../shared/bands.ts';
import { bearingDeg, distanceKm, toGrid, type LatLon } from '../../../shared/geo.ts';
import { PLAN_MODES, nextHour, searchParks, shiftsIn, sunIn, utcSplit, type ParksReply, type Plan, type PlanMode } from '../../../shared/activation.ts';
import type { Settings } from '../../../shared/features/activation.ts';
import { importParks, parkList } from './parks.ts';
import { PORTABLE, parkGrid, planHours } from './plan.ts';
import { GEAR, outlook } from './repeaters.ts';

const HOUR = 3600000;
const text = (q: Request, key: string) => (typeof q.query[key] === 'string' ? (q.query[key] as string).trim() : '');
function number(q: Request, key: string, name: string, lo: number, hi: number, otherwise?: number): number {
  const t = text(q, key);
  if (!t && otherwise !== undefined) return otherwise;
  const v = t ? Number(t) : NaN;
  if (!(v >= lo && v <= hi)) throw new HttpError(400, name + ' must be a number from ' + lo + ' to ' + hi);
  return v;
}
function choice(q: Request, key: string, name: string, options: readonly string[], otherwise: string): string {
  const t = text(q, key) || otherwise;
  if (!options.includes(t)) throw new HttpError(400, name + ' must be one of: ' + options.join(', '));
  return t;
}
/** 85 degrees is where the terrain tiles end. */
const place = (q: Request): LatLon => ({ lat: number(q, 'lat', 'Latitude', -85, 85), lon: number(q, 'lon', 'Longitude', -180, 180) });
function time(q: Request, key: string, more = 0): number {
  const t = text(q, key);
  if (!t) return nextHour(Date.now());
  const v = Date.parse(t);
  if (!/Z$/.test(t) || !Number.isFinite(v)) throw new HttpError(400, 'The start must be a time in UTC');
  if (v < Date.now() - HOUR || v > Date.now() + (7 * 24 + more) * HOUR) throw new HttpError(400, 'The start must be from 1 hour ago to 7 days ahead');
  return v;
}
const gear = (q: Request) => {
  const s = section<Settings>('activation');
  return { watts: number(q, 'watts', 'Power', 0.1, 1500, s.powerW), antenna: choice(q, 'antenna', 'Antenna', Object.keys(PORTABLE), s.antenna) };
};

async function parks(q: Request): Promise<ParksReply> {
  const { at, parks: all } = await parkList();
  const limit = Math.floor(number(q, 'limit', 'The limit', 1, 200, 40));
  const within = number(q, 'km', 'The distance', 1, 500, section<Settings>('activation').radiusKm);
  // Before setup, station() is an example, and a distance from it would mislead.
  const home = isConfigured() ? station() : null;
  const words = text(q, 'q').slice(0, 100);
  if (!all.length) return { at: null, listed: 0, matches: 0, parks: [] };
  if (!words && !home) throw new HttpError(409, 'Enter your station under Setup first, or search by name');
  const found = words ? searchParks(all, words, home) : all.map((p) => ({ p, km: distanceKm(home!, p) })).filter((x) => x.km <= within).sort((a, b) => a.km - b.km).map((x) => x.p);
  return { at, listed: all.length, matches: found.length, parks: found.slice(0, limit).map((p) => ({ ...p, km: home && distanceKm(home, p), bearing: home && bearingDeg(home, p) })) };
}

async function plan(q: Request): Promise<Plan> {
  const ref = text(q, 'ref').toUpperCase();
  const typed = text(q, 'lat') || text(q, 'lon') ? place(q) : null;
  const park = ref ? (await parkList()).parks.find((p) => p.ref === ref) ?? null : null;
  if (ref && !park) throw new HttpError(404, 'That park is not in the list');
  if (!park && !typed) throw new HttpError(400, 'Choose a park or enter a position');
  const at = typed ?? { lat: park!.lat, lon: park!.lon };
  if (Math.abs(at.lat) > 85) throw new HttpError(400, 'Places beyond 85 degrees are not covered');
  const start = time(q, 'start');
  const hours = number(q, 'hours', 'The length in hours', 1, 12, 3);
  if (!Number.isInteger(hours)) throw new HttpError(400, 'The length must be in whole hours');
  const mode = choice(q, 'mode', 'Mode', PLAN_MODES, 'SSB') as PlanMode;
  const { watts, antenna } = gear(q);
  const iono = await ionosphere();
  const end = start + hours * HOUR;
  return {
    park, position: { ...at, grid: toGrid(at.lat, at.lon) }, pinKm: park && typed ? distanceKm(park, typed) : null, start, end,
    utcSplit: utcSplit(start, end), shifts: park ? shiftsIn(park.lon, start, end, park.where.includes(',')) : [], sun: sunIn(at, start, end),
    hours: planHours({ tx: at, watts, antenna, iono, start, hours, mode }), basisOk: basisOk(iono.basis), soundings: iono.soundings.length, mode, watts, antenna,
  };
}

async function grid(q: Request) {
  const band = HF_BANDS.find((b) => b.id === text(q, 'band'));
  if (!band) throw new HttpError(400, 'Choose an HF band');
  const o = { tx: place(q), mhz: band.mhz, time: time(q, 't', 12), ...gear(q) };
  const iono = await ionosphere();
  return { grid: parkGrid({ ...o, iono }), basisOk: basisOk(iono.basis) };
}

export const feature: ServerFeature = {
  id: 'activation', sections: ['activation'],
  routes(r) {
    r.get('activation/parks', parks);
    r.post('activation/parks/import', (q) => importParks(q.body));
    r.get('activation/plan', plan);
    r.get('activation/grid', grid);
    r.get('activation/repeaters', (q) => outlook(place(q), choice(q, 'vhf', 'Radio', Object.keys(GEAR), section<Settings>('activation').vhf)));
  },
};
