// The logbook. Contacts arrive from ADIF files and from logging programs; the same contact from two
// places becomes one record, and what is already known is never lost.
import { randomUUID } from 'node:crypto';
import { constants, copyFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, atomicWrite, parsePrivate } from './cache.ts';
import { bus } from './core/exchange.ts';
import { fromGrid } from '../shared/geo.ts';
import { bandOf } from '../shared/bands.ts';

export type Confirm = 'lotw' | 'card' | 'credit' | 'eqsl' | 'qrz';
export type Qso = {
  id: string; call: string; time: number; band: string; mode: string; mhz?: number;
  /** null when the log gives neither a position nor a grid. Such a contact is not on the map. */
  lat: number | null; lon: number | null;
  grid: string; country: string;
  /** ADIF country number. */
  dxcc: number | null;
  state: string; vucc: string[]; confirmed: Confirm[];
  /** Where it came from: source name to that program's own ids, one per line. */
  sources: Record<string, string>;
};
/** A contact to save. Everything but the first four may be missing. */
export type NewQso = Pick<Qso, 'call' | 'time' | 'band' | 'mode'> & Partial<Omit<Qso, 'id' | 'sources'>>;
/** A country credit from LoTW that has no contact with it. */
export type Credit = { dxcc: number; band: string; mode: string };
export type SaveResult = { added: number; updated: number; total: number };

const FILE = path.join(DATA_DIR, 'log.json');
const CREDITS = path.join(DATA_DIR, 'credits.json');

const coord = (s?: string) => {
  const m = /^([NSEW])(\d{3}) (\d{2}\.\d+)$/i.exec(s ?? '');
  return m ? (Number(m[2]) + Number(m[3]) / 60) * (/[SW]/i.test(m[1]) ? -1 : 1) : null;
};
/** Reads one value of n characters. Some programs count bytes instead, which matters for accented names. */
function value(body: string, at: number, n: number): string {
  const v = body.slice(at, at + n);
  if (/^[\x00-\x7f]*$/.test(v) || /^\s*(<|$)/.test(body.slice(at + n, at + n + 4))) return v;
  return Buffer.from(v).subarray(0, n).toString('utf8').replace(/\u{fffd}+$/u, '');
}
function* records(body: string): Generator<Record<string, string>> {
  let rec: Record<string, string> = {};
  const re = /<([a-z0-9_]+)(?::(\d+))?(?::[a-z])?>/gi;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    const tag = m[1].toUpperCase();
    if (tag === 'EOR') { yield rec; rec = {}; continue; }
    const v = value(body, re.lastIndex, Number(m[2] ?? 0));
    rec[tag] = v.trim();
    re.lastIndex += v.length;
  }
}
const headerField = (head: string, name: string) => {
  const m = new RegExp('<' + name + ':(\\d+)(?::[a-z])?>', 'i').exec(head);
  return m ? head.slice(m.index + m[0].length, m.index + m[0].length + Number(m[1])).trim() : '';
};
const yes = (v?: string) => /^Y$/i.test(v ?? '');
const yesOrVerified = (v?: string) => /^[YV]$/i.test(v ?? '');
const dxccOf = (v?: string) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n < 1000 ? n : null; };

function confirmations(r: Record<string, string>, lotwFile: boolean): Confirm[] {
  const out = new Set<Confirm>();
  if (yesOrVerified(r.LOTW_QSL_RCVD) || (lotwFile && yes(r.QSL_RCVD))) out.add('lotw');
  if (!lotwFile && yesOrVerified(r.QSL_RCVD)) out.add('card');
  // For example DXCC:CARD&LOTW,DXCC_BAND:LOTW,WAS
  for (const c of (r.CREDIT_GRANTED ?? '').toUpperCase().split(',')) {
    const [name, media = ''] = c.trim().split(':');
    if (!/^(DXCC|WAS)([_-]|$)/.test(name)) continue;
    const list = media.split('&').map((x) => x.trim());
    const card = name.startsWith('DXCC') && list.includes('CARD');
    if (card) out.add('card');
    if (!card || list.length > 1) out.add('credit');
  }
  if (yes(r.EQSL_QSL_RCVD)) out.add('eqsl');
  if (/^C$/i.test(r.APP_QRZLOG_STATUS ?? '')) out.add('qrz');
  return [...out];
}

export function parseAdif(text: string): { qsos: NewQso[]; credits: Credit[]; skipped: number } {
  const start = text.search(/<eoh>/i);
  if (start < 0 && !/<eor>/i.test(text)) throw new Error('This is not an ADIF file.');
  const head = start >= 0 ? text.slice(0, start) : '';
  const program = headerField(head, 'PROGRAMID');
  const creditsOnly = /^LoTW qslcards/i.test(program);
  const lotwFile = /^LoTW$/i.test(program);
  const qsos: NewQso[] = [];
  const credits: Credit[] = [];
  let skipped = 0;
  for (const rec of records(start >= 0 ? text.slice(start + 5) : text)) {
    const mhz = Number(rec.FREQ);
    const band = (rec.BAND || bandOf(mhz)?.id || '').toLowerCase();
    const mode = (rec.SUBMODE || rec.MODE || '').toUpperCase();
    const dxcc = dxccOf(rec.DXCC);
    if (creditsOnly) { if (dxcc) credits.push({ dxcc, band, mode }); else skipped++; continue; }
    const lat = coord(rec.LAT);
    const lon = coord(rec.LON);
    const grid = (rec.GRIDSQUARE ?? '').slice(0, 8);
    const g = fromGrid(grid);
    const at = lat !== null && lon !== null ? { lat, lon } : g;
    const d = rec.QSO_DATE ?? '';
    const t = (rec.TIME_ON ?? '0000').padEnd(6, '0');
    const time = Date.parse(d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8) + 'T' + t.slice(0, 2) + ':' + t.slice(2, 4) + ':' + t.slice(4, 6) + 'Z');
    if (!rec.CALL || !Number.isFinite(time)) { skipped++; continue; }
    qsos.push({
      call: rec.CALL.toUpperCase(), time, band, mode, ...(mhz > 0 ? { mhz } : {}), lat: at?.lat ?? null, lon: at?.lon ?? null,
      grid: g ? grid : '', country: rec.COUNTRY ?? '', dxcc, state: (rec.STATE ?? '').toUpperCase().slice(0, 10),
      vucc: (rec.VUCC_GRIDS ?? '').toUpperCase().split(',').map((x) => x.trim()).filter((x) => fromGrid(x)), confirmed: confirmations(rec, lotwFile),
    });
  }
  return { qsos, credits, skipped };
}

// --- When are two records the same contact? ---------------------------------------------------------
const PARENT: Record<string, string> = {
  FT4: 'MFSK', FST4: 'MFSK', FST4W: 'MFSK', JS8: 'MFSK', Q65: 'MFSK', JTMS: 'MFSK', FSQCALL: 'MFSK', OLIVIA: 'MFSK',
  JT65A: 'JT65', JT65B: 'JT65', JT65C: 'JT65', JT4A: 'JT4', JT9A: 'JT9', ISCAT: 'ISCAT', FSK441: 'MSK144',
};
const norm = (m: string) => { const s = m.trim().toUpperCase(); return ['USB', 'LSB'].includes(s) ? 'SSB' : s; };
const parent = (m: string) => PARENT[m] ?? (/^Q?PSK\d/.test(m) ? 'PSK' : /^MFSK\d/.test(m) ? 'MFSK' : undefined);
const GROUPS = { PHONE: 'phone', PH: 'phone', VOICE: 'phone', DATA: 'data', DIGI: 'data', DIG: 'data', DIGITAL: 'data' } as Record<string, string>;
const groupOf = (m: string) => GROUPS[m] ?? (m === 'CW' ? 'cw' : ['SSB', 'AM', 'FM', 'DIGITALVOICE', 'DV'].includes(m) ? 'phone' : 'data');
/** One unknown, the same, a digital mode and its parent, or a group name such as DATA and a mode in it. */
export function sameMode(a: string, b: string): boolean {
  const [x, y] = [norm(a), norm(b)];
  return !x || !y || x === y || parent(x) === y || parent(y) === x || ((x in GROUPS || y in GROUPS) && groupOf(x) === groupOf(y));
}
const TWO_MINUTES = 120000;

/** Adds what b knows to a. Never swaps a known value for an empty one, and never drops a confirmation. */
function merge(a: Qso, b: NewQso): Qso {
  const out: Qso = { ...a };
  if (b.mode && (!a.mode || norm(a.mode) in GROUPS || parent(norm(b.mode)) === norm(a.mode))) out.mode = b.mode;
  if (b.mhz) out.mhz = b.mhz;
  const longer = (b.grid ?? '').toUpperCase();
  const was = a.grid.toUpperCase();
  if (longer && !was.startsWith(longer)) out.grid = b.grid!;
  const moved = out.grid !== a.grid && a.grid !== '';
  if (typeof b.lat === 'number' && typeof b.lon === 'number' && (a.lat === null || moved)) { out.lat = b.lat; out.lon = b.lon; }
  if (b.country) out.country = b.country;
  if (b.dxcc) out.dxcc = b.dxcc;
  if (b.state) out.state = b.state;
  out.vucc = [...new Set([...a.vucc, ...(b.vucc ?? [])])];
  out.confirmed = [...new Set([...a.confirmed, ...(b.confirmed ?? [])])];
  return out;
}
const known = (q: Qso) => JSON.stringify({ ...q, sources: 0 });

// --- Storage ----------------------------------------------------------------------------------------
let log: Promise<Qso[]> | null = null;
let granted: Promise<Credit[]> | null = null;
let oldFormat = false;
async function readList<T>(f: string, what: string): Promise<T[]> {
  try {
    const v = parsePrivate(await readFile(f, 'utf8'));
    if (!Array.isArray(v)) throw new Error('it holds no list');
    return v as T[];
  } catch (e: any) {
    if (e.code === 'ENOENT') return [];
    throw new Error('The saved ' + what + ' could not be read: ' + e.message);
  }
}
/** The whole log, newest first. Read from disk once; every caller shares the same load. Do not change what it returns. */
export const qsos = (): Promise<Qso[]> => (log ??= readList<Qso>(FILE, 'logbook').then((list) => list.map((q) => {
  if (!q.id) oldFormat = true;
  return { ...q, id: q.id ?? randomUUID(), lat: q.lat ?? null, lon: q.lon ?? null, grid: q.grid ?? '', country: q.country ?? '', dxcc: q.dxcc ?? null, state: q.state ?? '', vucc: q.vucc ?? [], confirmed: q.confirmed ?? [], sources: q.sources ?? { import: '' } };
})).catch((e) => { log = null; throw e; }));
export const credits = (): Promise<Credit[]> => (granted ??= readList<Credit>(CREDITS, 'LoTW credits').catch((e) => { granted = null; throw e; }));

async function store(next: Qso[]) {
  // The log of version 0.1 is copied once before it is first rewritten.
  if (oldFormat) await copyFile(FILE, FILE + '.before-0.2', constants.COPYFILE_EXCL).catch((e) => { if (e.code !== 'EEXIST') throw e; });
  next.sort((a, b) => b.time - a.time);
  await atomicWrite(FILE, JSON.stringify(next));
  oldFormat = false;
  log = Promise.resolve(next);
}
// Imports and logging programs can arrive together, so changes are applied one at a time.
let queue: Promise<unknown> = Promise.resolve();
const inTurn = <T,>(job: () => Promise<T>): Promise<T> => { const p = queue.then(job); queue = p.catch(() => {}); return p; };

const joinIds = (old: string | undefined, id: string) => [...new Set([...(old ?? '').split('\n'), id])].filter(Boolean).join('\n');

/** Save contacts. sourceIds, if given, runs alongside the list and lets removeQso find them again. */
export const saveQsos = (list: readonly NewQso[], source: string, sourceIds: readonly string[] = []): Promise<SaveResult> => inTurn(async () => {
  const all = [...(await qsos())];
  const key = (q: { call: string; band: string }) => q.call + '|' + q.band;
  const byKey = new Map<string, number[]>();
  all.forEach((q, i) => { const k = key(q); const at = byKey.get(k); if (at) at.push(i); else byKey.set(k, [i]); });
  let added = 0;
  const updated = new Set<number>();
  const before = all.length;
  list.forEach((given, n) => {
    const at0 = typeof given.lat === 'number' && typeof given.lon === 'number' ? { lat: given.lat, lon: given.lon } : fromGrid(given.grid);
    const q: NewQso = { ...given, lat: at0?.lat ?? null, lon: at0?.lon ?? null };
    const { call, time, band, mode } = q;
    const same = (byKey.get(key(q)) ?? []).filter((i) => Math.abs(all[i].time - time) <= TWO_MINUTES && sameMode(all[i].mode, mode));
    const i = same.sort((a, b) => Math.abs(all[a].time - time) - Math.abs(all[b].time - time))[0];
    const id = sourceIds[n] ?? '';
    if (i === undefined) {
      const at = byKey.get(key(q));
      if (at) at.push(all.length); else byKey.set(key(q), [all.length]);
      all.push({
        id: randomUUID(), call, time, band, mode, ...(q.mhz ? { mhz: q.mhz } : {}), lat: q.lat ?? null, lon: q.lon ?? null, grid: q.grid ?? '', country: q.country ?? '',
        dxcc: q.dxcc ?? null, state: q.state ?? '', vucc: q.vucc ?? [], confirmed: q.confirmed ?? [], sources: { [source]: id },
      });
      added++;
      return;
    }
    const next = merge(all[i], q);
    if (i < before && known(next) !== known(all[i])) updated.add(i);
    next.sources = { ...next.sources, [source]: joinIds(next.sources[source], id) };
    all[i] = next;
  });
  if (list.length) await store(all);
  const r = { added, updated: updated.size, total: all.length };
  if (added || updated.size) bus.emit('log', r);
  return r;
});

/**
 * Take back what one program added. The contact itself goes only when no other source has it and nothing
 * confirms it. Resolves false if there is no such contact.
 */
export const removeQso = (source: string, sourceId: string): Promise<boolean> => inTurn(async () => {
  if (!sourceId) return false;
  const all = [...(await qsos())];
  const i = all.findIndex((q) => Object.hasOwn(q.sources, source) && q.sources[source].split('\n').includes(sourceId));
  if (i < 0) return false;
  const left = all[i].sources[source].split('\n').filter((x) => x !== sourceId).join('\n');
  const sources = { ...all[i].sources, [source]: left };
  if (!left) delete sources[source];
  if (Object.keys(sources).length || all[i].confirmed.length) all[i] = { ...all[i], sources }; else all.splice(i, 1);
  const total = all.length;
  await store(all);
  bus.emit('log', { added: 0, updated: 1, total });
  return true;
});

const saveCredits = (list: Credit[]) => inTurn(async () => {
  const key = (c: Credit) => [c.dxcc, c.band, c.mode].join('|');
  const all = new Map((await credits()).map((c) => [key(c), c]));
  const before = all.size;
  for (const c of list) all.set(key(c), c);
  const next = [...all.values()];
  await atomicWrite(CREDITS, JSON.stringify(next));
  granted = Promise.resolve(next);
  const total = (await qsos()).length;
  bus.emit('log', { added: 0, updated: 0, total });
  return next.length - before;
});

export type ImportResult = SaveResult & { skipped: number; /** Saved, but with no location. */ noLocation: number; /** New LoTW credits. */ credits: number };
/**
 * believe: false for text that arrived over the network. A program on the air does not know of confirmations,
 * and they are never dropped again, so whatever such a text says about them is left out.
 */
export async function addAdif(text: string, source = 'import', believe = true): Promise<ImportResult> {
  const r = parseAdif(text);
  if (!believe) { r.credits = []; for (const q of r.qsos) q.confirmed = []; }
  const added = r.credits.length ? await saveCredits(r.credits) : 0;
  return { ...(await saveQsos(r.qsos, source)), skipped: r.skipped, noLocation: r.qsos.filter((q) => q.lat === null).length, credits: added };
}
