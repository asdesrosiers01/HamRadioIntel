import { HttpError, type ServerFeature } from '../../core/feature.ts';
import { isConfigured, section, station } from '../../config.ts';
import { exchange } from '../../core/exchange.ts';
import { repeaterList } from '../../feeds/world.ts';
import { bearingDeg, distanceKm } from '../../../shared/geo.ts';
import { REPEATER, bandOfReach, bothWays, cleanList, coversBand, freeSpace, limitOf, margins, surroundingsLoss, terrainLoss, wordFor, type Listing, type MyGear, type Profile, type Outcome, type ReachDetail, type ReachItem, type ReachReply } from '../../../shared/reach.ts';
import { buildingLoss, launchSlope } from '../../../shared/building.ts';
import type { BuildingSettings, Settings } from '../../../shared/features/reach.ts';
import { OUTCOMES, setMark, withMarks } from './marks.ts';
import { block, highest, prepare, profile } from './terrain.ts';

const MOST = 300;
type Mine = { lat: number; lon: number; heightM: number; gear: Record<'2m' | '70cm', MyGear>; house: BuildingSettings; assumed: string[] };
function mine(): Mine {
  const s = station();
  const a = s.antennas.find((x) => x.use === 'vhf');
  const assumed: string[] = [];
  if (!a) assumed.push('No VHF antenna is entered under Setup, so a small one 2 m up is assumed.');
  const gear = (band: '2m' | '70cm'): MyGear => {
    const radio = s.radios.find((r) => r.powerW < 100 && coversBand(r.bands, band));
    if (!radio) assumed.push('No ' + (band === '2m' ? '2 m' : '70 cm') + ' radio is entered under Setup, so 50 W is assumed.');
    return { watts: radio?.powerW ?? 50, gainDbi: a ? (band === '70cm' ? a.gainDbi70cm ?? a.gainDbi : a.gainDbi) : 2, lossDb: a ? a.lossDb ?? 2 : 0 };
  };
  const both = { '2m': gear('2m'), '70cm': gear('70cm') };
  if (a?.type === 'yagi') assumed.push('Your beam is taken to point at each repeater.');
  assumed.push('Each repeater: ' + REPEATER.watts + ' W and an antenna 10 to 40 m up. Lists do not give the real figures.');
  return { lat: s.lat, lon: s.lon, heightM: a ? (a.heightM + (a.endHeightM ?? a.heightM)) / 2 : 2, gear: both, house: section<BuildingSettings>('reach-building'), assumed };
}

const searchM = (l: Listing) => (l.place === 'rough' ? 1000 : 300);
/** The two places where the repeater may stand, with the ground on the way. */
async function profiles(me: Mine, l: Listing): Promise<Profile[]> {
  const top = await highest(l, searchM(l));
  // Under 250 m the formulas mean nothing, so such a point is left out.
  return Promise.all([l, top].filter((p) => distanceKm(me, p) >= 0.25).map((p) => profile(me, p)));
}

async function judge(me: Mine, l: Listing, set: Settings): Promise<ReachItem> {
  const { place, placeNote, up, ...rest } = l;
  const base = { ...rest, listedUp: up, km: distanceKm(me, l), bearing: bearingDeg(me, l), limit: 'equal' as const, hearDb: null, workDb: null, two: null,
    notes: [placeNote, /^(fm|nfm|)$/i.test(l.mode) ? '' : 'Estimated as if it were FM.', l.restriction && 'Listed as restricted: ' + l.restriction, l.also.length ? 'Also listed as ' + l.also.join(', ') : ''].filter(Boolean) };
  const none = (reason: string): ReachItem => ({ ...base, result: 'none', reason });
  if (place === 'none') return none(placeNote);
  if (base.km < 0.25) return place === 'good' ? { ...base, result: 'should', reason: 'Very close.' } : none('Too close to judge from a rough location.');
  let paths: Profile[];
  try { paths = await profiles(me, l); } catch { return none('Terrain data is missing.'); }
  const band = bandOfReach(l.outMhz)!;
  const mhz = (l.outMhz + l.inMhz) / 2;
  const around = surroundingsLoss(me.heightM, set.surroundings, mhz);
  let blocked = 0;
  const list = paths.flatMap((p) => REPEATER.heights.map(([h, weight]) => {
    const km = p.km[p.km.length - 1];
    const house = me.house.on ? buildingLoss(me.house, me.heightM, mhz, base.bearing, km * 1000, launchSlope(p.km, p.m, p.m[0] + me.heightM, p.m[p.m.length - 1] + h)) : 0;
    blocked = Math.max(blocked, house);
    // The surroundings already stand for ordinary houses, so the larger of the two counts, not both.
    const loss = freeSpace(mhz, km) + terrainLoss(p, around.height, h, mhz).total + Math.max(around.loss, house);
    return { weight, ...margins(loss, l.outMhz, l.inMhz, me.gear[band], set.surroundings) };
  }));
  const two = bothWays(list);
  if (!Number.isFinite(two)) return none('The path could not be worked out.');
  const mean = (k: 'hear' | 'work') => list.reduce((s, x) => s + x.weight * x[k], 0) / list.reduce((s, x) => s + x.weight, 0);
  const [hear, work] = [mean('hear'), mean('work')];
  const limit = limitOf(hear, work);
  if (blocked >= 3) base.notes.push('Your building is in the way.');
  return { ...base, result: wordFor(two, place === 'rough'), limit, two, hearDb: Math.round(hear), workDb: Math.round(work),
    reason: limit === 'work' ? 'You will probably hear it before you can get into it.' : limit === 'hear' ? 'You will probably get into it before you can hear it.' : 'Both directions are about equal.' };
}

type Held = { key: string; until: number; reply: Promise<ReachReply>; list: Listing[] };
let held: Held | null = null;
const ORDER = { should: 0, may: 1, unlikely: 2, none: 3 };
async function reach(): Promise<{ reply: ReachReply; me: Mine; list: Listing[]; set: Settings }> {
  if (!isConfigured()) throw new HttpError(409, 'Enter your station under Setup first');
  const raw = await repeaterList().catch(() => { throw new HttpError(502, 'The repeater list is not available. Try again later.'); });
  const set = section<Settings>('reach');
  const me = mine();
  const key = JSON.stringify([me, set, raw.at]);
  if (held?.key !== key || Date.now() > held.until) {
    const { list, skipped } = cleanList(raw.data, (p) => distanceKm(me, p) <= set.radiusKm, set.showOff);
    list.sort((a, b) => distanceKm(me, a) - distanceKm(me, b));
    const near = list.slice(0, MOST);
    const work = async (): Promise<ReachReply> => {
      const missing = near.length ? await prepare(block(me, set.radiusKm + 1)) : 0;
      const items: ReachItem[] = [];
      // In order of bearing, so that neighbours share decoded tiles. Other requests get their turn in between.
      for (const l of [...near].sort((a, b) => bearingDeg(me, a) - bearingDeg(me, b))) { items.push(await judge(me, l, set)); await new Promise((r) => setImmediate(r)); }
      items.sort((a, b) => Number(b.listedUp) - Number(a.listedUp) || ORDER[a.result] - ORDER[b.result] || a.km - b.km);
      return { listAt: raw.at, stale: raw.stale, radiusKm: set.radiusKm, total: list.length, assumed: me.assumed, skipped, missingTerrain: missing > 0, items, score: null };
    };
    const mineNow: Held = { key, until: Date.now() + 86400000, list: near, reply: work() };
    held = mineNow;
    mineNow.reply.then((r) => { if (r.missingTerrain) mineNow.until = Date.now() + 600000; }, () => { if (held === mineNow) held = null; });
  }
  const now = held;
  // The age can change while the list stays the same.
  const done = await now.reply;
  return { reply: { ...done, ...(await withMarks(done.items, me)), stale: raw.stale }, me, list: now.list, set };
}

async function detail(id: string): Promise<ReachDetail> {
  const { reply, me, list, set } = await reach();
  const item = reply.items.find((x) => x.id === id);
  const l = list.find((x) => x.id === id);
  if (!item || !l) throw new HttpError(404, 'That repeater is not in the list');
  if (item.two === null) return { item, assumed: me.assumed, profile: null };
  const p = (await profiles(me, l)).at(-1)!;
  const d = p.km[p.km.length - 1];
  const mhz = (l.outMhz + l.inMhz) / 2;
  const a = p.m[0] + surroundingsLoss(me.heightM, set.surroundings, mhz).height;
  const b = p.m[p.m.length - 1] + 20;
  const line = (x: number) => a + ((b - a) * x) / d;
  const bulged = p.m.map((m, i) => m + (500 * p.km[i] * (d - p.km[i])) / (6371 * (4 / 3)));
  // What matters is height over the line in units of the clearance zone at that point.
  const zone = p.km.map((x) => Math.sqrt((299.79 / mhz) * 1000 * ((x * (d - x)) / d)));
  let worst = -1;
  for (let i = 1; i < p.km.length - 1; i++) if (worst < 0 || (bulged[i] - line(p.km[i])) / zone[i] > (bulged[worst] - line(p.km[worst])) / zone[worst]) worst = i;
  const above = bulged[worst] - line(p.km[worst]);
  const every = Math.ceil(p.km.length / 290);
  const keep = p.km.map((_, i) => i).filter((i) => i % every === 0 || i === worst || i === p.km.length - 1);
  const r = (x: number) => Math.round(x * 10) / 10;
  return { item, assumed: me.assumed, profile: {
    km: keep.map((i) => Math.round(p.km[i] * 100) / 100), groundM: keep.map((i) => r(bulged[i])), lineM: keep.map((i) => r(line(p.km[i]))), clearM: keep.map((i) => r(line(p.km[i]) - 0.6 * zone[i])),
    obstacle: above > -0.6 * zone[worst] ? { km: r(p.km[worst]), aboveM: Math.round(above) } : null,
  } };
}

async function mark(id: string, body: any): Promise<ReachReply> {
  if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'outcome' || !(body.outcome === null || OUTCOMES.includes(body.outcome))) throw new HttpError(400, 'Choose worked, heard, not reached, or nothing');
  const { reply, me } = await reach();
  const item = reply.items.find((x) => x.id === id);
  if (!item) throw new HttpError(404, 'That repeater is not in the list');
  await setMark(item, body.outcome as Outcome | null, me);
  return (await reach()).reply;
}

exchange.reach = async () => (await reach()).reply;

export const feature: ServerFeature = {
  id: 'reach', sections: ['reach', 'reach-building'],
  routes(r) {
    r.get('reach', async () => (await reach()).reply);
    r.get('reach/:id', (q) => detail(String(q.params.id)));
    r.post('reach/:id/mark', (q) => mark(String(q.params.id), q.body));
  },
};
