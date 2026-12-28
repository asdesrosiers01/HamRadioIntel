import { HttpError, type ServerFeature } from '../../core/feature.ts';
import { json, memo } from '../../cache.ts';
import { isConfigured, section } from '../../config.ts';
import { ionosphere, solar } from '../../feeds/space.ts';
import { NOISE, REFERENCE, basisOk, hf } from '../../propagation.ts';
import { HF_BANDS } from '../../../shared/bands.ts';
import { altitudeDeg, bearingDeg, distanceKm, geomagneticLat, greatCircle, subsolar, toGrid, type LatLon } from '../../../shared/geo.ts';
import { predictPath } from '../../../shared/propagation.ts';
import { NEAR_KM, periodEnd, planAntenna, squareOf, weekQuery, type Evidence, type PlannerReply, type Row } from '../../../shared/planner.ts';
import type { Settings } from '../../../shared/features/planner.ts';
import { createQueue } from './queue.ts';

const HOUR = 3600000;
const queue = createQueue();
const good = new Map<string, { at: number; end: number; rows: Row[]; bandDays: Record<string, number> }>();
const running = new Map<string, Promise<Evidence>>();
const failed = new Map<string, { until: number; reason: string }>();

export function readWeek(data: unknown[]): Pick<Evidence, 'rows' | 'bandDays'> {
  const days: Record<string, Set<number>> = {};
  const rows = data.flatMap((x) => {
    const [code, h, list, n, link] = x as [unknown, unknown, unknown, unknown, unknown];
    const band = HF_BANDS.find((b) => b.wspr === Number(code))?.id;
    const seen = Array.isArray(list) ? [...new Set(list.map(Number).filter((d) => d >= 0 && d < 7))] : [];
    if (!band || !seen.length || !(Number(h) >= 0 && Number(h) < 24) || !Number.isFinite(Number(link))) return [];
    for (const d of seen) (days[band] ??= new Set()).add(d);
    return [{ band, h: Number(h), days: seen.length, n: Number(n), link: Number(link) }];
  });
  return { rows, bandDays: Object.fromEntries(Object.entries(days).map(([b, s]) => [b, s.size])) };
}

const nothing = (state: Evidence['state'], reason: string): Evidence => ({ state, at: null, reason, rows: [], bandDays: {} });
async function evidence(here: LatLon, there: LatLon, now: number): Promise<Evidence> {
  if (!isConfigured()) return nothing('off', 'Enter your station under Setup to use WSPR reports.');
  if (!section<Settings>('planner').wspr) return nothing('off', 'WSPR reports are off, so this is only a rough guess.');
  const [a, b] = [squareOf(here), squareOf(there)];
  if (distanceKm(a, b) < NEAR_KM) return nothing('near', 'This place is too close for WSPR reports to be compared.');
  const key = [a.lat, a.lon, b.lat, b.lon].join();
  const end = periodEnd(now);
  const old = good.get(key);
  if (old?.end === end) return { state: 'ok', at: old.at, reason: '', rows: old.rows, bandDays: old.bandDays };
  const without = (reason: string): Evidence => (old && now - old.at < 24 * HOUR ? { state: 'stale', at: old.at, reason, rows: old.rows, bandDays: old.bandDays } : nothing('error', reason));
  const wait = failed.get(key);
  if (wait && now < wait.until) return without(wait.reason);
  let job = running.get(key);
  if (!job) {
    job = (async (): Promise<Evidence> => {
      try {
        const r = await queue(() => json('https://db1.wspr.live/?query=' + encodeURIComponent(weekQuery(a, b, end)), {
          feed: 'WSPR.live', ttl: 10800, disk: false, timeout: 45000, check: (t) => { if (!Array.isArray(JSON.parse(t).data)) throw new Error('The reply was not in the expected form'); },
        }));
        const week = readWeek(r.data);
        good.delete(key);
        good.set(key, { at: Date.now(), end, ...week });
        if (good.size > 50) good.delete(good.keys().next().value!);
        failed.delete(key);
        return { state: 'ok', at: Date.now(), reason: '', ...week };
      } catch (e: any) {
        if (failed.size > 200) failed.clear();
        // A full queue is not a fault of the service, so the next try may come at once.
        if (!e.busy) failed.set(key, { until: Date.now() + 60000, reason: e.message });
        return without(e.message);
      }
    })().finally(() => running.delete(key));
    running.set(key, job);
  }
  return job;
}

function coordinate(v: unknown, name: string, most: number): number {
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, 'Choose a place first');
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > most) throw new HttpError(400, name + ' must be from -' + most + ' to ' + most);
  return n;
}

async function stormNote(here: LatLon, there: LatLon): Promise<string | null> {
  const s = await solar().catch(() => null);
  const strong = (s?.kp ?? 0) >= 5 || [1, 2].some((i) => Number(s?.scales?.[i]?.G?.Scale) >= 1);
  return strong && greatCircle(here, there).some(([lon, lat]) => Math.abs(geomagneticLat({ lat, lon })) >= 50) ? 'Geomagnetic storm: expect worse than last week.' : null;
}

async function plan(there: LatLon): Promise<PlannerReply> {
  const now = Date.now();
  const start = Math.floor(now / HOUR) * HOUR;
  const { s, ant, watts } = hf();
  const model = () => memo(['planner', there.lat.toFixed(2), there.lon.toFixed(2), start].join(), 300, async () => {
    const iono = await ionosphere();
    const caches = Array.from({ length: 24 }, () => new Map());
    const bands = Object.fromEntries(HF_BANDS.map((b) => [b.id, caches.map((cache, i) => Math.round(10 * predictPath({
      tx: s, rx: there, mhz: b.mhz, powerW: watts, time: start + (i + 0.5) * HOUR, txAnt: planAntenna(ant), rxAnt: REFERENCE, noise: NOISE, cache,
      // The absorption map holds for now only.
      iono: i > 0 ? { ...iono, drap: null } : iono,
    }).snr) / 10)]));
    return { bands, basisOk: basisOk(iono.basis) };
  }).catch((e) => { console.error('Path planner model:', e); return { bands: {} as Record<string, number[]>, basisOk: false }; });
  const [found, m, storm] = await Promise.all([evidence(s, there, now), model(), stormNote(s, there)]);
  const up = (p: LatLon) => Array.from({ length: 24 }, (_, i) => altitudeDeg(p, subsolar(start + (i + 0.5) * HOUR)) > -0.833);
  return {
    time: now, start, place: { ...there, grid: toGrid(there.lat, there.lon) },
    km: Math.max(30, distanceKm(s, there)), bearing: bearingDeg(s, there), back: bearingDeg(there, s),
    watts, antenna: ant, reference: REFERENCE, evidence: found, model: m.bands, basisOk: m.basisOk, sun: { here: up(s), there: up(there) }, storm,
  };
}

export const feature: ServerFeature = {
  id: 'planner', sections: ['planner'],
  routes(r) {
    r.get('planner', (q) => plan({ lat: coordinate(q.query.lat, 'Latitude', 89.9), lon: coordinate(q.query.lon, 'Longitude', 180) }));
  },
};
