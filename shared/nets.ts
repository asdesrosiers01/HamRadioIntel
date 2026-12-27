// The user's own nets: their form, and when they meet. Pure, so the server and the page agree.
import { TIME } from './sections.ts';

export const NET_TYPES = ['ARES', 'SKYWARN', 'Traffic', 'Club', 'Other'] as const;
export type NetRule =
  /** 0 is Sunday. */
  | { kind: 'weekly'; days: number[] }
  /** nth is 1 to 5, or -1 for the last. */
  | { kind: 'monthly'; nth: number[]; day: number }
  | { kind: 'activated' };
export type Net = {
  id: string; name: string; type: (typeof NET_TYPES)[number];
  mhz?: number; mode?: string; tone?: string; repeater?: string;
  tz: string; rule: NetRule;
  /** HH:MM in tz. Without meaning for nets that meet only when activated. */
  start: string;
  minutes: number;
  /** 1 to 12. Missing means all year. */
  months?: number[];
  notes?: string; link?: string; remind: boolean;
};
export type Session = { start: number; end: number };
export type NetsReply = {
  rev: number; nets: Net[];
  /** By schedule, for the next 7 days, with those on now. */
  sessions: (Session & { id: string })[];
  onNow: string[];
  /** A problem with the saved file, or ''. */
  warning: string;
};
export type Reading = 'not expected' | 'likely' | 'possible' | 'reports wanted' | 'unclear';
export type Outlook = {
  state: 'ok' | 'none' | 'off' | 'unavailable';
  office: string; zone: string; product: 'HWO' | 'AFD' | null;
  issued: number | null; expires: number | null;
  /** How this program reads the text. */
  reading: Reading | null;
  /** The words of the National Weather Service. */
  text: string; url: string;
  /** Why there is no statement, or that a newer one could not be looked for. */
  reason: string;
};

export const MAX_NETS = 300;
const MIN = 60000;
const DAY = 86400000;

// --- Time -------------------------------------------------------------------------------------------
const formats = new Map<string, Intl.DateTimeFormat>();
/** Throws if the time zone is not known. */
function format(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) formats.set(tz, f = new Intl.DateTimeFormat('en-US', { timeZone: tz, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
  return f;
}
/** What the clock in tz shows at t, written as if it were UTC. */
export function wall(tz: string, t: number): number {
  const p: Record<string, number> = {};
  for (const x of format(tz).formatToParts(t)) p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
/** When the clock in tz first shows this time. If the clock skips it, the first moment after the skip. */
function moment(tz: string, shown: number): number {
  const offset = (t: number) => wall(tz, t) - t;
  const both = [offset(shown - DAY), offset(shown + DAY)];
  // The larger offset gives the earlier moment, so a time that occurs twice is taken the first time.
  let [lo, hi] = [shown - Math.max(...both), shown - Math.min(...both)];
  for (const t of [lo, hi]) if (wall(tz, t) === shown) return t;
  while (hi - lo > 1000) { const m = Math.floor((lo + hi) / 2000) * 1000; if (wall(tz, m) < shown) lo = m; else hi = m; }
  return hi;
}
/** Does the net meet on this calendar day? day is midnight, written as UTC. */
function meets(net: Net, day: number): boolean {
  const d = new Date(day);
  const r = net.rule;
  if (r.kind === 'activated' || (net.months && !net.months.includes(d.getUTCMonth() + 1))) return false;
  if (r.kind === 'weekly') return r.days.includes(d.getUTCDay());
  if (d.getUTCDay() !== r.day) return false;
  return r.nth.includes(Math.ceil(d.getUTCDate() / 7)) || (r.nth.includes(-1) && new Date(day + 7 * DAY).getUTCMonth() !== d.getUTCMonth());
}
function on(net: Net, day: number): Session {
  const start = moment(net.tz, day + (Number(net.start.slice(0, 2)) * 60 + Number(net.start.slice(3))) * MIN);
  return { start, end: start + net.minutes * MIN };
}
const dayOf = (tz: string, t: number) => Math.floor(wall(tz, t) / DAY) * DAY;

/** Every session with some part between from and to, by schedule. */
export function sessions(net: Net, from: number, to: number): Session[] {
  const out: Session[] = [];
  if (net.rule.kind === 'activated' || !(to > from)) return out;
  const last = dayOf(net.tz, to) + DAY;
  for (let day = dayOf(net.tz, from - net.minutes * MIN) - DAY; day <= last; day += DAY) {
    if (!meets(net, day)) continue;
    const s = on(net, day);
    if (s.start < to && s.end > from) out.push(s);
  }
  return out;
}
/** The next session that has not started. null if there is none. */
export function next(net: Net, now: number): Session | null {
  if (net.rule.kind === 'activated') return null;
  const first = dayOf(net.tz, now) - DAY;
  // A 5th weekday in February comes once in 28 years, or 40 around the year 2100.
  for (let i = 0; i < 41 * 366; i++) if (meets(net, first + i * DAY)) { const s = on(net, first + i * DAY); if (s.start > now) return s; }
  return null;
}
/** The session that is on at this time by schedule, or null. */
export const onNow = (net: Net, now: number): Session | null => sessions(net, now, now + 1).at(-1) ?? null;

// --- Reading a list ---------------------------------------------------------------------------------
type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);

/** A clean list, or an error that names the net and the field. Unknown fields are left out. */
export function parseNets(raw: unknown): Net[] {
  if (!Array.isArray(raw)) throw new Error('This is not a list of nets');
  if (raw.length > MAX_NETS) throw new Error('At most ' + MAX_NETS + ' nets can be saved');
  const ids = new Set<string>();
  return raw.map((n: unknown, i) => {
    const label = 'Net ' + (i + 1) + (isObject(n) && typeof n.name === 'string' && n.name.trim() ? ' (' + n.name.trim().slice(0, 40) + ')' : '') + ': ';
    const fail = (m: string): never => { throw new Error(label + m); };
    if (!isObject(n)) return fail('is not readable');
    const none = (v: unknown) => v === undefined || v === null || v === '';
    const text = (key: string, name: string, max: number, lines = false): string | undefined => {
      const v = n[key];
      if (none(v)) return undefined;
      if (typeof v !== 'string') return fail(name + ' must be text');
      const s = v.replace(/\r\n?/g, '\n').trim();
      if (s.length > max) fail(name + ' must be ' + max + ' characters or fewer');
      if ((lines ? /[\x00-\x08\x0b-\x1f\x7f]/ : /[\x00-\x1f\x7f]/).test(s)) fail(name + ' has characters that are not allowed');
      return s || undefined;
    };
    const whole = (v: unknown, name: string, lo: number, hi: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : fail(name + ' must be a whole number from ' + lo + ' to ' + hi));
    const several = (v: unknown, name: string, ok: (x: number) => boolean): number[] => {
      if (!Array.isArray(v) || !v.length) return fail('choose at least one ' + name);
      if (!v.every((x) => Number.isInteger(x) && ok(x))) fail(name + ' has a value that is not possible');
      return [...new Set(v as number[])].sort((a, b) => a - b);
    };
    const id = text('id', 'id', 64) ?? fail('id is missing');
    if (ids.has(id)) fail('id is used by another net');
    ids.add(id);
    const name = text('name', 'name', 80) ?? fail('name is missing');
    const type = NET_TYPES.find((t) => t === n.type) ?? fail('type must be one of: ' + NET_TYPES.join(', '));
    let mhz: number | undefined;
    if (!none(n.mhz)) mhz = typeof n.mhz === 'number' && n.mhz >= 0.1 && n.mhz <= 300000 ? n.mhz : fail('frequency must be a number from 0.1 to 300000 MHz');
    const tz = text('tz', 'time zone', 64) ?? fail('time zone is missing');
    try { format(tz); } catch { fail('time zone is not known, use one such as America/New_York'); }
    const r = isObject(n.rule) ? n.rule : fail('the days it meets are missing');
    const rule: NetRule =
      r.kind === 'weekly' ? { kind: 'weekly', days: several(r.days, 'weekday', (x) => x >= 0 && x <= 6) }
      : r.kind === 'monthly' ? { kind: 'monthly', nth: several(r.nth, 'week of the month', (x) => x === -1 || (x >= 1 && x <= 5)), day: whole(r.day, 'weekday', 0, 6) }
      : r.kind === 'activated' ? { kind: 'activated' } : fail('the days it meets must be weekly, monthly or activated');
    const free = rule.kind === 'activated';
    const start = free && none(n.start) ? '00:00' : typeof n.start === 'string' && TIME.test(n.start) ? n.start : fail('start must be a time such as 19:00');
    const minutes = free && none(n.minutes) ? 60 : whole(n.minutes, 'length in minutes', 5, 1440);
    const months = none(n.months) || (Array.isArray(n.months) && !n.months.length) ? undefined : several(n.months, 'month', (x) => x >= 1 && x <= 12);
    let link = text('link', 'link', 500);
    if (link) {
      const u = URL.canParse(link) ? new URL(link) : null;
      if (!u || !/^https?:$/.test(u.protocol)) fail('link must start with http:// or https://');
      link = u!.href;
    }
    if (!none(n.remind) && typeof n.remind !== 'boolean') fail('remind must be true or false');
    const net: Net = { id, name, type, mhz, mode: text('mode', 'mode', 20), tone: text('tone', 'tone', 40), repeater: text('repeater', 'repeater', 80), tz, rule, start, minutes, months, notes: text('notes', 'notes', 1000, true), link, remind: n.remind !== false };
    return Object.fromEntries(Object.entries(net).filter(([, v]) => v !== undefined)) as Net;
  });
}

const content = ({ id: _, ...rest }: Net) => JSON.stringify(rest);
/**
 * What a file would add to the list. A net that is the same in everything but its id is not added again.
 * raw is a list, or an object with nets, as the export writes it.
 */
export function compareImport(raw: unknown, have: readonly Net[], newId: () => string): { fresh: Net[]; same: number } {
  const list = isObject(raw) ? raw.nets : raw;
  if (!Array.isArray(list)) throw new Error('This file has no list of nets');
  if (list.length > MAX_NETS) throw new Error('At most ' + MAX_NETS + ' nets can be saved');
  // Ids only matter inside one list, so every net of a file gets a new one.
  const nets = parseNets(list.map((n) => (isObject(n) ? { ...n, id: newId() } : n)));
  const seen = new Set(have.map(content));
  const fresh = nets.filter((n) => { const c = content(n); if (seen.has(c)) return false; seen.add(c); return true; });
  if (have.length + fresh.length > MAX_NETS) throw new Error('With this file you would have more than ' + MAX_NETS + ' nets');
  return { fresh, same: nets.length - fresh.length };
}

// --- Words ------------------------------------------------------------------------------------------
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const NTH: [number, string][] = [[1, '1st'], [2, '2nd'], [3, '3rd'], [4, '4th'], [5, '5th'], [-1, 'Last']];
const and = (a: string[]) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1));
/** When a net meets, in words. */
export function schedule(net: Net): string {
  const r = net.rule;
  if (r.kind === 'activated') return 'When activated';
  const days = r.kind === 'weekly' ? (r.days.length === 7 ? 'Every day' : 'Every ' + and(r.days.map((d) => DAYS[d])))
    : 'Every ' + and(NTH.filter(([n]) => r.nth.includes(n)).map(([, w]) => w.toLowerCase())) + ' ' + DAYS[r.day] + ' of the month';
  return days + ' at ' + net.start + ' (' + net.tz + ')' + (net.months ? ', only in ' + and(net.months.map((m) => MONTHS[m - 1])) : '');
}
/** Frequency, mode, tone and repeater on one line. */
export const channel = (net: Net) => [net.mhz !== undefined ? net.mhz.toFixed(Math.max(3, Math.min(6, (String(net.mhz).split('.')[1] ?? '').length))) + ' MHz' : '', net.mode, net.tone ? 'tone ' + net.tone : '', net.repeater].filter(Boolean).join(', ');
