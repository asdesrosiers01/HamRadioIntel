// Repeaters that can probably be used from the park, by the same method as "Repeaters you can reach".
import { HttpError } from '../../core/feature.ts';
import { repeaterList } from '../../feeds/world.ts';
import { block, prepare, profilesTo } from '../../terrain.ts';
import { bearingDeg, distanceKm, type LatLon } from '../../../shared/geo.ts';
import { REPEATER, bothWays, cleanList, freeSpace, margins, surroundingsLoss, terrainLoss, wordFor, type Listing, type MyGear, type Word } from '../../../shared/reach.ts';
import type { Outlook, OutlookReply } from '../../../shared/activation.ts';

const WITHIN = 50;
const MOST = 40;
const HEIGHT = 1.5;
const AROUND = 'trees';
/** Assumed equipment in the park. A handheld antenna is a poor one. */
export const GEAR: Record<string, MyGear> = { handheld: { watts: 5, gainDbi: -5, lossDb: 0 }, mobile: { watts: 50, gainDbi: 2, lossDb: 1 } };
const ORDER = { should: 0, may: 1, unlikely: 2, none: 3 };

async function judge(from: LatLon, l: Listing, gear: MyGear): Promise<{ result: Word; note: string }> {
  if (l.place === 'none') return { result: 'none', note: l.placeNote };
  if (distanceKm(from, l) < 0.25) return l.place === 'good' ? { result: 'should', note: 'Very close.' } : { result: 'none', note: 'Too close to judge from a rough location.' };
  let paths;
  try { paths = await profilesTo(from, l); } catch { return { result: 'none', note: 'Terrain data is missing.' }; }
  const mhz = (l.outMhz + l.inMhz) / 2;
  const around = surroundingsLoss(HEIGHT, AROUND, mhz);
  const list = paths.flatMap((p) => REPEATER.heights.map(([h, weight]) => ({ weight, ...margins(freeSpace(mhz, p.km[p.km.length - 1]) + terrainLoss(p, around.height, h, mhz).total + around.loss, l.outMhz, l.inMhz, gear, AROUND) })));
  return { result: wordFor(bothWays(list), l.place === 'rough'), note: [l.placeNote, l.restriction && 'Listed as restricted: ' + l.restriction].filter(Boolean).join(' ') };
}
/** Nothing is kept: the tiles are cached already, and a kept answer would also keep a passing fault. */
export async function outlook(from: LatLon, vhf: string): Promise<OutlookReply> {
  const raw = await repeaterList().catch(() => { throw new HttpError(502, 'The repeater list is not available. Try again later.'); });
  const { list } = cleanList(raw.data, (p) => distanceKm(from, p) <= WITHIN, false);
  const near = list.sort((a, b) => distanceKm(from, a) - distanceKm(from, b)).slice(0, MOST);
  const missing = near.length ? await prepare(block(from, WITHIN + 1)) : 0;
  const repeaters: Outlook[] = [];
  for (const l of near) {
    repeaters.push({ call: l.call, mhz: l.outMhz, offset: Math.round((l.inMhz - l.outMhz) * 1e6) / 1e6, mode: l.mode, tone: l.tone, city: l.city, km: distanceKm(from, l), bearing: bearingDeg(from, l), ...(await judge(from, l, GEAR[vhf])) });
    await new Promise((r) => setImmediate(r));
  }
  repeaters.sort((a, b) => ORDER[a.result] - ORDER[b.result] || a.km - b.km);
  return { repeaters, matches: list.length, missingTerrain: missing > 0, listAt: raw.at, stale: raw.stale };
}
