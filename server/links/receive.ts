// What the links to logging programs share: checking a contact, saving it, and telling the page how it went.
import { parseAdif, saveQsos, type NewQso } from '../adif.ts';
import { push } from '../core/live.ts';
import { ALL_BANDS } from '../../shared/bands.ts';
import type { Received } from '../../shared/features/logging.ts';
import { fromGrid } from '../../shared/geo.ts';

/** A callsign as logged, or null if it cannot be one. */
export const cleanCall = (s: string): string | null => { const c = s.trim().toUpperCase(); return /^[A-Z0-9/]{1,15}$/.test(c) && /[A-Z0-9]/.test(c) ? c : null; };
/** A grid square, or '' if there is none. RR73 is a farewell, not a place. */
export const cleanGrid = (s: string): string => { const g = s.trim(); return g.length >= 4 && fromGrid(g) && g.toUpperCase() !== 'RR73' ? g : ''; };
export const cleanMode = (s: string): string => { const m = s.trim().toUpperCase(); return m === 'USB' || m === 'LSB' ? 'SSB' : /^[A-Z0-9-]{1,20}$/.test(m) ? m : ''; };

/** Bands that the map does not use, by their names in ADIF. */
const MORE: [string, number, number][] = [
  ['2190m', 0.1357, 0.1378], ['630m', 0.472, 0.479], ['560m', 0.501, 0.504], ['8m', 40, 45], ['5m', 54.000001, 69.9], ['4m', 70, 71], ['23cm', 1240, 1300], ['13cm', 2300, 2450],
  ['9cm', 3300, 3500], ['6cm', 5650, 5925], ['3cm', 10000, 10500], ['1.25cm', 24000, 24250], ['6mm', 47000, 47200], ['4mm', 75500, 81000], ['2.5mm', 119980, 123000], ['2mm', 134000, 149000], ['1mm', 241000, 250000],
];
const BANDS: [string, number, number][] = [...ALL_BANDS.map((b): [string, number, number] => [b.id, b.lo, b.hi]), ...MORE];
export const bandName = (mhz: number): string => BANDS.find(([, lo, hi]) => mhz >= lo && mhz <= hi)?.[0] ?? '';
/** A band from the text of a program: 20, 20m, 1.25 or .70 */
export function bandFromText(s: string): string {
  const t = s.trim().toLowerCase().replace(',', '.');
  const n = Number(t);
  const names = !t || Number.isNaN(n) ? [t] : [n + 'm', n + 'cm', Math.round(n * 100) + 'cm'];
  return names.find((x) => BANDS.some(([id]) => id === x)) ?? '';
}

/** UTC time from numbers, or null if there is no such date and time. */
export function utc(y: number, mo: number, d: number, h: number, mi: number, s: number): number | null {
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  return y >= 1900 && y < 2200 && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d && h < 24 && mi < 60 && s < 60 ? t.getTime() : null;
}

/** The text of the first tag with this name, up to the next tag, so a tag that is never closed does no harm. */
export function tag(xml: string, name: string): string {
  const m = new RegExp('<\\s*' + name + '(?:\\s[^<>]*)?>([^<]*)', 'i').exec(xml);
  if (!m) return '';
  const names: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return m[1].replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (all, dec, hex, word) => {
    if (word) return names[word.toLowerCase()];
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  }).trim();
}

/** Contacts in the ADIF text of a program. One that it says is confirmed is not believed. */
export function fromAdif(text: string): { list: NewQso[]; refused: number } {
  const all = parseAdif(text);
  const list = all.qsos.flatMap((q) => { const call = cleanCall(q.call); return call ? [{ ...q, call, confirmed: [] }] : []; });
  return { list, refused: all.skipped + all.qsos.length - list.length };
}

type Last = NonNullable<Received['last']>;
const active = new Map<string, Received>();
/** Every logging link that is on. */
export const received = (): Received[] => [...active.values()];

const same = (a: Last, b: Last) => a.call === b.call && a.band === b.band && Math.abs(a.time - b.time) <= 120000;
const MAX_WAITING = 2000;
/** Counts and saves the contacts of one link. changed is called when there is a new error, or one is over. */
export function receiver(name: string, source: string, changed: () => void) {
  const r: Received = { name, count: 0, last: null, ignored: 0, error: '' };
  active.set(name, r);
  let recent: Last[] = [];
  let lost: Last[] = [];
  const report = (text: string) => {
    r.error = text;
    console.error(name + ': ' + text);
    changed();
    push('log', { error: text });
  };
  /** Counts, once: one contact can come in two forms, or twice. */
  const note = (q: NewQso, edit: boolean): Last => {
    const it: Last = { call: q.call, band: q.band, mode: q.mode, time: q.time };
    if (!edit && !recent.some((x) => same(x, it))) { r.count++; recent = [it, ...recent].slice(0, 200); }
    return (r.last = it);
  };
  /** Never rejects. All of them are saved in one write. */
  const store = async (list: readonly NewQso[], its: readonly Last[], id = '', before?: () => Promise<unknown>): Promise<void> => {
    try {
      await before?.();
      const result = await saveQsos(list, source, list.map(() => id));
      const left = lost.filter((x) => !its.some((it) => same(x, it)));
      // It was lost before, but has come again and is saved now.
      if (left.length < lost.length) { lost = left; if (!lost.length) { r.error = ''; changed(); } }
      push('log', result);
    } catch (e: any) {
      const fresh = its.filter((it) => !lost.some((x) => same(x, it)));
      if (!fresh.length) return;
      lost = [...lost, ...fresh].slice(-1000);
      const at = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      report((lost.length === 1 ? 'A contact was not saved at ' : lost.length + ' contacts were not saved, the last at ') + at + ': ' + (e?.message ?? e) + '. It was with ' + fresh.at(-1)!.call + '. To add it later, import the log file of ' + name + ' under Setup.');
    }
  };
  let waiting: { q: NewQso; it: Last }[] = [];
  let saving = false;
  return {
    error: () => r.error,
    ignore(n = 1) { r.ignored += n; },
    report,
    /** Never rejects. An edit is not counted. before, if given, is done first, and if it fails nothing is saved. */
    save: (q: NewQso, id = '', edit = false, before?: () => Promise<unknown>): Promise<void> => store([q], [note(q, edit)], id, before),
    /** For a program that can send many at once: what comes while the log is being written goes together into the next write. */
    saveSoon(list: readonly NewQso[]) {
      const room = MAX_WAITING - waiting.length;
      if (list.length > room) report(list.length - room + ' contacts were not saved, because too many came at once. Import the log file of ' + name + ' under Setup.');
      waiting.push(...list.slice(0, room).map((q) => ({ q, it: note(q, false) })));
      if (saving) return;
      saving = true;
      void (async () => {
        while (waiting.length) { const now = waiting; waiting = []; await store(now.map((x) => x.q), now.map((x) => x.it)); }
        saving = false;
      })();
    },
    end() { if (active.get(name) === r) active.delete(name); },
  };
}
export type Receiver = ReturnType<typeof receiver>;
