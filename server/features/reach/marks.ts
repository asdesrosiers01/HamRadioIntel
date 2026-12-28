// What the operator found on the air, kept in the data folder, which git ignores.
import { readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, atomicWrite, parsePrivate } from '../../cache.ts';
import { distanceKm, type LatLon } from '../../../shared/geo.ts';
import type { Outcome, ReachItem, Score, Word } from '../../../shared/reach.ts';

const FILE = path.join(DATA_DIR, 'reach.json');
/** said is the word shown when the mark was set, so that a later change of settings does not rewrite the score. */
type Mark = { outcome: Outcome; said: Word; at: number; place: LatLon; call: string; mhz: number };
let marks: Promise<Record<string, Mark>> | null = null;
let turn: Promise<unknown> = Promise.resolve();
export const OUTCOMES: readonly Outcome[] = ['worked', 'heard', 'no'];
const valid = (m: any): m is Mark => m && OUTCOMES.includes(m.outcome) && typeof m.said === 'string' && Number.isFinite(m.at) && Number.isFinite(m.place?.lat) && Number.isFinite(m.place?.lon) && typeof m.call === 'string' && Number.isFinite(m.mhz);

const load = () => (marks ??= (async () => {
  let body: string;
  try { body = await readFile(FILE, 'utf8'); } catch (e: any) { if (e.code === 'ENOENT') return {}; marks = null; throw new Error('Your repeater marks could not be opened (' + e.code + ')'); }
  try {
    const v = parsePrivate(body)?.marks;
    if (!v || typeof v !== 'object') throw new Error('not in the expected form');
    return Object.fromEntries(Object.entries(v).filter(([, m]) => valid(m))) as Record<string, Mark>;
  } catch {
    await rename(FILE, FILE + '.broken-' + Date.now());
    console.error('Repeater marks were damaged. The old file is kept in the data folder.');
    return {};
  }
})());

export function setMark(item: ReachItem, outcome: Outcome | null, here: LatLon): Promise<void> {
  const job = turn.then(async () => {
    const all = { ...(await load()) };
    if (outcome === null) delete all[item.id];
    else {
      const old = all[item.id];
      all[item.id] = { outcome, said: old?.outcome === outcome ? old.said : item.result, at: Date.now(), place: { lat: Math.round(here.lat * 100) / 100, lon: Math.round(here.lon * 100) / 100 }, call: item.call, mhz: item.outMhz };
    }
    await atomicWrite(FILE, JSON.stringify({ version: 1, marks: all }));
    marks = Promise.resolve(all);
  });
  turn = job.catch(() => {});
  return job;
}

/** Adds the marks that still hold: the same listing, and the station within 2 km of where it was. */
export async function withMarks(items: readonly ReachItem[], here: LatLon): Promise<{ items: ReachItem[]; score: Score | null }> {
  const all = await load();
  const score: Score = { marked: 0, shouldWorked: 0, shouldTotal: 0, unlikelyWorked: 0, unlikelyTotal: 0 };
  const out = items.map((x) => {
    const m = Object.hasOwn(all, x.id) ? all[x.id] : undefined;
    if (!m || distanceKm(here, m.place) > 2) return x;
    if (m.call !== x.call || m.mhz !== x.outMhz) return { ...x, notes: [...x.notes, 'The listing changed since you marked it.'] };
    score.marked++;
    if (m.said === 'should') { score.shouldTotal++; if (m.outcome === 'worked') score.shouldWorked++; }
    if (m.said === 'unlikely') { score.unlikelyTotal++; if (m.outcome === 'worked') score.unlikelyWorked++; }
    return { ...x, mark: { outcome: m.outcome, at: m.at } };
  });
  return { items: out, score: score.marked ? score : null };
}
