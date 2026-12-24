import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './cache.ts';
import { fromGrid } from '../shared/geo.ts';
import { bandOf } from '../shared/bands.ts';

export type Qso = { call: string; time: number; band: string; mode: string; lat: number; lon: number; grid: string; country: string };
const FILE = path.join(DATA_DIR, 'log.json');
let log: Promise<Qso[]> | null = null;

const coord = (s?: string) => {
  const m = /^([NSEW])(\d{3}) (\d{2}\.\d+)$/i.exec(s ?? '');
  return m ? (Number(m[2]) + Number(m[3]) / 60) * (/[SW]/i.test(m[1]) ? -1 : 1) : null;
};
export function parseAdif(text: string): { qsos: Qso[]; skipped: number } {
  const start = text.search(/<eoh>/i);
  const body = start >= 0 ? text.slice(start + 5) : text;
  const qsos: Qso[] = [];
  let skipped = 0;
  let rec: Record<string, string> = {};
  const re = /<([a-z0-9_]+)(?::(\d+))?(?::[a-z])?>/gi;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    const tag = m[1].toUpperCase();
    if (tag !== 'EOR') {
      const n = Number(m[2] ?? 0);
      rec[tag] = body.slice(re.lastIndex, re.lastIndex + n).trim();
      re.lastIndex += n;
      continue;
    }
    const lat = coord(rec.LAT);
    const lon = coord(rec.LON);
    const g = fromGrid(rec.GRIDSQUARE);
    const at = lat !== null && lon !== null ? { lat, lon } : g;
    const d = rec.QSO_DATE ?? '';
    const t = (rec.TIME_ON ?? '0000').padEnd(6, '0');
    const time = Date.parse(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z`);
    if (rec.CALL && at && Number.isFinite(time)) {
      qsos.push({ call: rec.CALL.toUpperCase(), time, band: (rec.BAND || bandOf(Number(rec.FREQ))?.id || '').toLowerCase(), mode: rec.SUBMODE || rec.MODE || '', ...at, grid: rec.GRIDSQUARE ?? '', country: rec.COUNTRY ?? '' });
    } else skipped++;
    rec = {};
  }
  return { qsos, skipped };
}
/** Read from disk once; every caller shares the same load. */
export const qsos = (): Promise<Qso[]> => (log ??= readFile(FILE, 'utf8').then((t) => JSON.parse(t) as Qso[]).catch((e) => {
  if (e.code === 'ENOENT') return [];
  log = null;
  throw new Error('The saved logbook could not be read: ' + e.message);
}));

// Imports and WSJT-X contacts can arrive together, so they are applied one at a time.
let queue: Promise<unknown> = Promise.resolve();
export function addAdif(text: string): Promise<{ added: number; skipped: number; total: number }> {
  const job = queue.then(async () => {
    const { qsos: add, skipped } = parseAdif(text);
    const key = (q: Qso) => q.call + q.time + q.band;
    const all = new Map((await qsos()).map((q) => [key(q), q]));
    const before = all.size;
    for (const q of add) all.set(key(q), q);
    const next = [...all.values()].sort((a, b) => b.time - a.time);
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(FILE + '.tmp', JSON.stringify(next));
    await rename(FILE + '.tmp', FILE);
    log = Promise.resolve(next);
    return { added: all.size - before, skipped, total: all.size };
  });
  queue = job.catch(() => {});
  return job;
}
