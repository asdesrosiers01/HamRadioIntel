// One screen for the first minutes of a storm or a power failure, and a radio plan to print.
import { feedStatus } from '../../cache.ts';
import { isConfigured, section, station } from '../../config.ts';
import { coverage } from '../../coverage.ts';
import { exchange } from '../../core/exchange.ts';
import type { ServerFeature } from '../../core/feature.ts';
import { FIELD, USABLE, forTraffic, internetState, nextNets, simplexReach, twoWay, type Card, type EmergencyState, type FieldKind, type NetLine, type Repeaters, type Simplex, type Weather } from '../../../shared/emergency.ts';
import type { Settings } from '../../../shared/features/emergency.ts';
import { damage, newPlan, savePlan, saved, setBoard, swapPlan } from './store.ts';
import { weather } from './weather.ts';

const HOUR = 3600000;
const LIMIT = 8000;
type Slot = { key: string; last: Card<any> | null; job: Promise<Card<any>> | null };
const slots = new Map<string, Slot>();
/** Everything a card depends on. A result for another place or radio is never shown as if it were for this one. */
const basis = () => { const s = station(); return JSON.stringify([s.lat, s.lon, s.radios, s.antennas, s.settings.weather, s.settings.reach, s.settings['reach-building']]); };
/** Never waits longer than 8 seconds: a slow source gives the last result, or "loading", and goes on by itself. */
async function card<T>(name: string, make: () => Promise<Card<T>>, wait = LIMIT): Promise<Card<T>> {
  if (!isConfigured()) return { state: 'off', at: null, reason: 'Enter your station under Setup first.', data: null };
  const key = basis();
  let slot = slots.get(name);
  if (slot?.key !== key) slots.set(name, slot = { key, last: null, job: null });
  const mine = slot;
  mine.job ??= make().catch((e): Card<T> => ({ state: 'failed', at: null, reason: String(e?.message ?? e), data: null }))
    .then((c) => { if (c.data || !mine.last?.data) mine.last = c; else mine.last = { ...mine.last, state: 'old', reason: c.reason }; return mine.last; }).finally(() => { mine.job = null; });
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Card<T>>((r) => { timer = setTimeout(() => r(mine.last?.data ? { ...mine.last, state: 'old', reason: 'The source is slow to answer.' } : { state: 'loading', at: null, data: null }), wait); });
  return Promise.race([mine.job as Promise<Card<T>>, late]).finally(() => clearTimeout(timer));
}

const repeaters = async (): Promise<Card<Repeaters>> => {
  const r = await exchange.reach();
  return { state: r.stale || Date.now() - r.listAt > 48 * HOUR ? 'old' : 'ok', at: r.listAt, data: { items: forTraffic(r.items), radiusKm: r.radiusKm, assumed: r.assumed, missingTerrain: r.missingTerrain } };
};
const simplex = async (band: '2m' | '70cm', field: FieldKind): Promise<Card<Simplex>> => {
  const me = { lat: station().lat, lon: station().lon };
  const c = await coverage(band === '2m' ? 146 : 446, 2).catch(() => { throw new Error('Terrain data is missing.'); });
  const f = FIELD[field];
  return { state: 'ok', at: null, data: { ...simplexReach(c.grid, me, (v) => twoWay(v, c.powerW, f.watts, f.gainDbi) >= USABLE), baseW: c.powerW, antennaM: c.antennaM, antennaAssumed: c.antennaAssumed, radioAssumed: c.radioAssumed, field } };
};
const simplexCard = (q: { band?: unknown; field?: unknown }, wait?: number) => {
  const set = section<Settings>('emergency');
  const band = q.band === '2m' || q.band === '70cm' ? q.band : set.band;
  const field = q.field === 'handheld' || q.field === 'mobile' ? q.field : set.field;
  return card('simplex ' + band + ' ' + field, () => simplex(band, field), wait);
};

async function state(): Promise<EmergencyState> {
  const now = Date.now();
  const s = await saved();
  let [nets, netsProblem]: [NetLine[], string] = [[], ''];
  try { nets = nextNets(await exchange.nets(now), now); } catch (e: any) { netsProblem = e?.message ?? 'Your nets could not be read'; }
  return { rev: s.rev, plan: s.plan, hasPrevious: !!s.previous, board: s.board, nets, netsProblem, internet: internetState(feedStatus(), now), damaged: damage() };
}

export type Ready = { items: { name: string; ok: boolean; text: string }[] };
let preparing: Promise<Ready> | null = null;
/** Fetches all that the view needs, so that it is stored before the Internet goes. */
const prepare = () => (preparing ??= (async (): Promise<Ready> => {
  const items: Ready['items'] = [];
  const long = 280000;
  const note = <T>(name: string, c: Card<T>, good: (d: T) => string) => { const ok = c.state === 'ok' && !!c.data; items.push({ name, ok, text: ok ? good(c.data!) : c.reason ?? (c.state === 'loading' ? 'Still loading' : 'Could not be refreshed') }); };
  note<Weather>('Weather', await card('weather', weather, long), (d) => d.blocks!.length + ' forecast blocks and the alerts');
  note<Repeaters>('Repeaters', await card('repeaters', repeaters, long), (d) => d.items.length + ' within ' + d.radiusKm + ' km');
  for (const band of ['2m', '70cm'] as const) note<Simplex>('Simplex range on ' + (band === '2m' ? '2 m' : '70 cm'), await simplexCard({ band }, long), () => 'Stored');
  return { items };
})().finally(() => { preparing = null; }));

export const feature: ServerFeature = {
  id: 'emergency', sections: ['emergency'],
  routes(r) {
    r.get('emergency/weather', () => card('weather', weather));
    r.get('emergency/repeaters', () => card('repeaters', repeaters));
    r.get('emergency/simplex', (q) => simplexCard(q.query));
    r.get('emergency/state', state);
    r.put('emergency/plan', async (q) => { await savePlan(q.body); return state(); });
    r.post('emergency/plan/new', async (q) => { await newPlan(q.body); return state(); });
    r.post('emergency/plan/swap', async (q) => { await swapPlan(q.body); return state(); });
    r.put('emergency/board', async (q) => { await setBoard(q.body); return state(); });
    r.post('emergency/prepare', prepare);
  },
};
