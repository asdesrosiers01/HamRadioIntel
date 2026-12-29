// The emergency view: the radio plan, weather alerts, simplex range and the Internet check. Pure, so the server and the page agree.
import { ALL_BANDS, bandOf } from './bands.ts';
import { D, EARTH_KM, destination, distanceKm, type LatLon } from './geo.ts';
import { wall } from './nets.ts';
import type { ReachItem } from './reach.ts';
import type { Grid } from './types.ts';

/** ok: as new as it should be. old: a stored copy. loading: ask again soon. off: does not apply here, see reason. */
export type Card<T> = { state: 'ok' | 'old' | 'loading' | 'failed' | 'off'; at: number | null; reason?: string; data: T | null };
/** start is null for a net that meets only when it is activated. */
export type NetLine = { id: string; name: string; hz: number | null; mode: string; tone: string; repeater: string; start: number | null; end: number | null };

const MIN = 60000;
const HOUR = 60 * MIN;
const text = (v: unknown, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// --- Radio plan -------------------------------------------------------------------------------------
export type Width = 'N' | 'W' | '';
export type PlanRow = {
  id: string; zone: string; ch: string; function: string; name: string; assignment: string;
  /** Whole hertz. */
  rxHz: number | null; rxWidth: Width; rxTone: string;
  /** null means receive only, or not known if txUnknown is true. */
  txHz: number | null; txWidth: Width; txTone: string; txUnknown: boolean;
  mode: 'A' | 'D' | 'M'; remarks: string;
};
/** from, to and preparedAt are clock times in zoneName, YYYY-MM-DDTHH:MM. The server sets preparedAt when it saves. */
export type Plan = { incident: string; preparedAt: string; from: string; to: string; zoneName: string; rows: PlanRow[]; instructions: string; preparedBy: string; page: string };
export const BOARD = { power: 'Mains power', cell: 'Cell phones', internet: 'Internet', repeaters: 'Local repeaters' } as const;
export const BOARD_STATES = { unknown: 'Not known', ok: 'Working', partial: 'Partly', out: 'Out' } as const;
export type BoardKey = keyof typeof BOARD;
export type BoardLine = { state: keyof typeof BOARD_STATES; note: string; at: number | null };
export type Board = Record<BoardKey, BoardLine>;
export type Internet = { state: 'working' | 'down' | 'unknown'; at: number | null };
export type EmergencyState = { rev: number; plan: Plan; hasPrevious: boolean; board: Board; nets: NetLine[]; netsProblem: string; internet: Internet; damaged: string };

export const MAX_ROWS = 40;
/** What the clock in tz shows, as YYYY-MM-DDTHH:MM. */
export const clockText = (tz: string, t: number) => new Date(wall(tz, t)).toISOString().slice(0, 16);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function field(o: Record<string, unknown>, key: string, name: string, max: number, lines = false): string {
  const v = o[key] ?? '';
  if (typeof v !== 'string') throw new Error(name + ' must be text');
  const s = v.replace(/\r\n?/g, '\n').trim();
  if (s.length > max) throw new Error(name + ' must be ' + max + ' characters or fewer');
  if ((lines ? /[\x00-\x08\x0b-\x1f\x7f]/ : /[\x00-\x1f\x7f]/).test(s)) throw new Error(name + ' has characters that are not allowed');
  return s;
}
const oneOf = <T extends string>(v: unknown, name: string, list: readonly T[]): T => { const x = list.find((i) => i === v); if (x === undefined) throw new Error(name + ' is not one of the choices'); return x; };
const hertz = (v: unknown, name: string): number | null => {
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 100000 || v > 6e9) throw new Error(name + ' must be from 0.1 to 6000 MHz');
  return v;
};
const realTime = (v: string, name: string) => { const t = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v) ? Date.parse(v + ':00Z') : NaN; if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 16) !== v) throw new Error(name + ' is not a date and time'); return v; };

/** A clean plan, or an error that names the field. */
export function parsePlan(raw: unknown): Plan {
  if (!isObject(raw)) throw new Error('This is not a radio plan');
  const zoneName = field(raw, 'zoneName', 'Time zone', 64);
  try { wall(zoneName || 'none', 0); } catch { throw new Error('Time zone is not known, use one such as America/New_York'); }
  const from = realTime(field(raw, 'from', 'Start', 16), 'Start');
  const to = realTime(field(raw, 'to', 'End', 16), 'End');
  if (to <= from) throw new Error('End must be later than the start');
  if (!Array.isArray(raw.rows)) throw new Error('Channels are missing');
  if (raw.rows.length > MAX_ROWS) throw new Error('At most ' + MAX_ROWS + ' channels fit in a plan');
  const ids = new Set<string>();
  const rows = raw.rows.map((r: unknown, i): PlanRow => {
    const at = 'Row ' + (i + 1) + ': ';
    if (!isObject(r)) throw new Error(at + 'not readable');
    const id = field(r, 'id', at + 'id', 64);
    if (!id || ids.has(id)) throw new Error(at + 'id is missing or used twice');
    ids.add(id);
    const txHz = hertz(r.txHz ?? null, at + 'TX');
    return {
      id, zone: field(r, 'zone', at + 'zone', 6), ch: field(r, 'ch', at + 'channel', 4), function: field(r, 'function', at + 'function', 24), name: field(r, 'name', at + 'name', 40), assignment: field(r, 'assignment', at + 'assignment', 40),
      rxHz: hertz(r.rxHz ?? null, at + 'RX'), rxWidth: oneOf(r.rxWidth, at + 'RX width', ['N', 'W', '']), rxTone: field(r, 'rxTone', at + 'RX tone', 12),
      txHz, txWidth: oneOf(r.txWidth, at + 'TX width', ['N', 'W', '']), txTone: field(r, 'txTone', at + 'TX tone', 12), txUnknown: txHz === null && r.txUnknown === true,
      mode: oneOf(r.mode, at + 'mode', ['A', 'D', 'M']), remarks: field(r, 'remarks', at + 'remarks', 120),
    };
  });
  return { incident: field(raw, 'incident', 'Incident name', 60), preparedAt: realTime(field(raw, 'preparedAt', 'Time prepared', 16), 'Time prepared'), from, to, zoneName, rows, instructions: field(raw, 'instructions', 'Special instructions', 1500, true), preparedBy: field(raw, 'preparedBy', 'Prepared by', 60), page: field(raw, 'page', 'Page', 8) };
}
export const parseBoardLine = (raw: unknown): { key: BoardKey; line: Omit<BoardLine, 'at'> } => {
  if (!isObject(raw)) throw new Error('This is not a status');
  return { key: oneOf(raw.key, 'Service', Object.keys(BOARD) as BoardKey[]), line: { state: oneOf(raw.state, 'Status', Object.keys(BOARD_STATES) as BoardLine['state'][]), note: field(raw, 'note', 'Note', 120) } };
};

const blank = { zone: '', ch: '', function: '', name: '', assignment: '', rxHz: null, rxWidth: '', rxTone: '', txHz: null, txWidth: '', txTone: '', txUnknown: false, mode: 'A', remarks: '' } as const;
export const newRow = (id: string, more: Partial<PlanRow> = {}): PlanRow => ({ ...blank, id, ...more });
export const simplexRow = (id: string, hz: number): PlanRow => newRow(id, { function: 'Tactical', name: 'Simplex', rxHz: hz, rxWidth: 'W', txHz: hz, txWidth: 'W', remarks: hz === 146520000 ? 'National calling frequency. Agree on another for traffic.' : '' });
export function defaultPlan(now: number, tz: string, preparedBy: string): Plan {
  const start = Math.ceil(now / HOUR) * HOUR;
  return { incident: '', preparedAt: clockText(tz, now), from: clockText(tz, start), to: clockText(tz, start + 12 * HOUR), zoneName: tz, rows: [{ ...simplexRow('first', 146520000), ch: '1' }], instructions: '', preparedBy, page: '' };
}
export const emptyBoard = (): Board => Object.fromEntries(Object.keys(BOARD).map((k) => [k, { state: 'unknown', note: '', at: null }])) as unknown as Board;

/** 146775000 becomes 146.7750, the four decimals the form asks for. */
export function fourDecimals(hz: number): string {
  const n = String(Math.round(hz / 100)).padStart(5, '0');
  return n.slice(0, -4) + '.' + n.slice(-4);
}
/** Set when four decimals do not show the exact frequency. */
export const exactly = (hz: number | null) => (hz !== null && hz % 100 ? 'Exact ' + hz / 1e6 : '');
/** A tone from a listing: 100 becomes 100.0, codes stay, and zero is none. */
export function tone(v: string): string {
  const s = v.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return s.slice(0, 12);
  const n = Number(s);
  return n >= 60 && n <= 260 ? n.toFixed(1) : n === 0 ? '' : s.slice(0, 12);
}
export const isAnalog = (mode: string) => /FM/i.test(mode) || !mode.trim();
export function repeaterRow(id: string, x: ReachItem): PlanRow {
  const mode = x.mode.trim().toUpperCase();
  const kind = !isAnalog(mode) ? 'D' : /^(|N?FM)$/.test(mode) ? 'A' : 'M';
  const width = kind === 'D' || /NFM/.test(mode) ? 'N' : 'W';
  const [rxHz, txHz] = [Math.round(x.outMhz * 1e6), Math.round(x.inMhz * 1e6)];
  return newRow(id, { function: 'Repeater', name: text([x.call, x.city].filter(Boolean).join(' '), 40), rxHz, rxWidth: width, txHz, txWidth: width, txTone: tone(x.tone), mode: kind, remarks: text([Math.round(x.km) + ' km', exactly(rxHz)].filter(Boolean).join('. '), 120) });
}
export function netRow(id: string, n: NetLine): PlanRow {
  const vhf = n.hz !== null && n.hz >= 50e6;
  const digital = !!n.mode && !/FM|SSB|USB|LSB|CW|AM/i.test(n.mode);
  // A repeater's transmit frequency is not in the net list, and guessing it would put a wrong one on paper.
  const unknown = n.hz === null || (vhf && !!n.repeater);
  return newRow(id, { function: 'Net', name: text(n.name, 40), rxHz: n.hz, rxWidth: vhf ? 'W' : '', txHz: unknown ? null : n.hz, txWidth: vhf ? 'W' : '', txTone: tone(n.tone), txUnknown: unknown, mode: digital ? 'D' : 'A', remarks: text([n.repeater, vhf ? '' : n.mode].filter(Boolean).join('. '), 120) });
}
/** What is odd about a plan. None of this stops saving or printing. */
export function planWarnings(p: Plan, now: number): string[] {
  const out: string[] = [];
  if (!p.incident) out.push('The incident has no name.');
  if (p.to < clockText(p.zoneName, now)) out.push('The operational period is over.');
  const seen = new Set<string>();
  p.rows.forEach((r, i) => {
    const who = r.ch ? 'Ch ' + r.ch : 'Row ' + (i + 1);
    if (r.rxHz === null && !r.name) out.push(who + ' has neither a frequency nor a name.');
    const key = r.zone + '/' + r.ch;
    if (r.ch && seen.has(key)) out.push(who + ' is used twice.');
    seen.add(key);
    if (r.txUnknown) out.push(who + ': the transmit frequency is not known. Enter it.');
    if (r.txHz !== null && !bandOf(r.txHz / 1e6)) out.push(who + ' transmits outside the amateur bands this program knows (' + ALL_BANDS[0].id + ' to ' + ALL_BANDS.at(-1)!.id + '). Leave TX empty for receive only.');
    if (r.function === 'Repeater' && r.txHz !== null && !r.txTone && r.mode !== 'D') out.push(who + ': the listing gives no tone.');
  });
  return out;
}

// --- Weather ----------------------------------------------------------------------------------------
export type Alert = { id: string; event: string; severity: string; headline: string; area: string; instruction: string; end: number | null; /** Its time ran out in a stored copy, and no update could be had. */ overdue: boolean };
export type Block = { start: number; end: number; low: number; high: number; unit: string; wind: number | null; rain: number | null; words: string };
export type Weather = {
  zones: string[]; zonesTyped: boolean;
  /** null if there has never been a list. No list is not the same as an empty one. */
  alerts: Alert[] | null; alertsAt: number | null; alertsStale: boolean;
  blocks: Block[] | null; forecastAt: number | null; forecastStale: boolean;
  transmitter: string; problems: string[];
};
const SEVERITY = ['Extreme', 'Severe', 'Moderate', 'Minor'];
const rank = (s: string) => (SEVERITY.indexOf(s) + 1 || 9);
const time = (v: unknown) => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
const OVERDUE = 12 * HOUR;
/**
 * The alerts still in force. "expires" is when the message lapses, often long before the event ends, so it counts
 * only when there is no "ends". In a stored copy a lapsed message may have been renewed since, so it stays, marked.
 */
export function readAlerts(features: readonly any[], stale: boolean, now: number): Alert[] {
  const out = new Map<string, Alert>();
  for (const f of features) {
    const p = f?.properties;
    if (!p || typeof p.event !== 'string' || p.messageType === 'Cancel') continue;
    const id = String(p.id ?? f.id ?? p.event + p.sent);
    const [ends, expires] = [time(p.ends), time(p.expires)];
    const end = ends ?? expires;
    const over = end !== null && end <= now;
    const overdue = over && stale && ends === null && now - end < OVERDUE;
    if ((over && !overdue) || out.has(id)) continue;
    out.set(id, { id, event: text(p.event, 100), severity: text(p.severity, 20) || 'Unknown', headline: text(p.headline, 400), area: text(p.areaDesc, 1000), instruction: String(p.instruction ?? '').trim().slice(0, 4000), end, overdue });
  }
  return [...out.values()].sort((a, b) => rank(a.severity) - rank(b.severity) || (a.end ?? Infinity) - (b.end ?? Infinity) || a.event.localeCompare(b.event));
}
/** "No alerts" is said only for a list this new, by the clock of the page. */
export const ALERTS_GOOD_FOR = 10 * MIN;
export function alertsLine(w: Pick<Weather, 'alerts' | 'alertsAt' | 'alertsStale' | 'zones'>, now: number, hm: (t: number) => string): { clear: boolean; line: string } {
  if (w.alertsAt === null || !w.alerts) return { clear: false, line: 'Alerts could not be checked.' };
  const good = !w.alertsStale && now - w.alertsAt < ALERTS_GOOD_FOR && now >= w.alertsAt - MIN;
  if (!good) return { clear: false, line: 'Alerts could not be checked since ' + hm(w.alertsAt) + '.' };
  return w.alerts.length ? { clear: false, line: 'For ' + w.zones.join(', ') + '. Checked ' + hm(w.alertsAt) + '.' } : { clear: true, line: 'No alerts for ' + w.zones.join(', ') + '. Checked ' + hm(w.alertsAt) + '.' };
}
/** Four blocks of three hours from the running hour. Fewer if the forecast ends sooner, none if it has run out. */
export function forecastBlocks(periods: readonly any[], now: number): Block[] {
  const hours = periods.map((p) => ({ p, start: time(p?.startTime), end: time(p?.endTime) })).filter((x): x is { p: any; start: number; end: number } => x.start !== null && x.end !== null && x.end > now && x.start < now + 12 * HOUR && Number.isFinite(x.p.temperature)).sort((a, b) => a.start - b.start).slice(0, 12);
  const out: Block[] = [];
  for (let i = 0; i < hours.length; i += 3) {
    const part = hours.slice(i, i + 3);
    const temps = part.map((x) => x.p.temperature as number);
    const winds = part.flatMap((x) => (String(x.p.windSpeed ?? '').match(/\d+/g) ?? []).map(Number));
    const chance = (x: { p: any }) => { const v = x.p.probabilityOfPrecipitation?.value; return typeof v === 'number' ? v : null; };
    const known = part.map(chance).filter((v) => v !== null);
    const top = part.reduce((a, b) => ((chance(b) ?? -1) > (chance(a) ?? -1) ? b : a));
    out.push({ start: part[0].start, end: part.at(-1)!.end, low: Math.min(...temps), high: Math.max(...temps), unit: text(part[0].p.temperatureUnit, 2), wind: winds.length ? Math.max(...winds) : null, rain: known.length ? Math.max(...known) : null, words: text(top.p.shortForecast, 80) });
  }
  return out;
}

// --- Simplex range ----------------------------------------------------------------------------------
/** The other station. Both are assumptions: a car radio with a whip, and a handheld with a rubber antenna near the body. */
export const FIELD = { handheld: { watts: 5, gainDbi: -5, name: '5 W handheld' }, mobile: { watts: 50, gainDbi: 0, name: '50 W mobile' } } as const;
export type FieldKind = keyof typeof FIELD;
/** dBm. 12 dB above the coverage map's "Fringe", for fading and noise. A judgement, not a measurement. */
export const USABLE = -107;
export type Simplex = { reachKm: number[]; areaKm2: number; baseW: number; antennaM: number; antennaAssumed: boolean; radioAssumed: boolean; field: FieldKind };
export const DIRECTIONS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const dbm = (w: number) => 30 + 10 * Math.log10(w);
/** The weaker direction. The loss is the same both ways, so only a weaker transmitter at the far end counts. */
export const twoWay = (gridDbm: number, baseW: number, fieldW: number, fieldGainDbi: number) => gridDbm + fieldGainDbi + Math.min(0, dbm(fieldW) - dbm(baseW));
/** How far a signal stays usable in 16 directions, km, and the usable area. */
export function simplexReach(g: Grid, me: LatLon, usable: (dbm: number) => boolean): { reachKm: number[]; areaKm2: number } {
  const at = (p: LatLon) => {
    const [r, c] = [Math.round((p.lat - g.lat0) / g.dLat), Math.round((p.lon - g.lon0) / g.dLon)];
    return r < 0 || c < 0 || r >= g.rows || c >= g.cols ? null : g.values[r * g.cols + c];
  };
  const reachKm = DIRECTIONS.map((_, k) => {
    let [good, all, far] = [0, 0, 0];
    for (let r = 1; r <= 100; r++) {
      const here = [-10, -5, 0, 5, 10].map((o) => at(destination(me, (k * 22.5 + o + 360) % 360, r))).filter((v): v is number => v !== null);
      const ok = here.filter(usable).length;
      good += ok; all += here.length;
      // Mostly usable up to here, and still usable here. Without the second part the range runs on past the edge.
      if (here.length && good >= 0.9 * all && ok >= 0.6 * here.length) far = r;
    }
    return far;
  });
  let area = 0;
  for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) { const v = g.values[r * g.cols + c]; if (v !== null && usable(v)) area += Math.cos((g.lat0 + r * g.dLat) * D); }
  return { reachKm, areaKm2: Math.round(area * g.dLat * g.dLon * (EARTH_KM * D) ** 2) };
}

// --- Repeaters --------------------------------------------------------------------------------------
export type Repeaters = { items: ReachItem[]; radiusKm: number; assumed: string[]; missingTerrain: boolean };
const place = (x: ReachItem) => (x.mark ? { worked: 0, heard: 3, no: 6 }[x.mark.outcome] : { should: 1, may: 2, none: 4, unlikely: 5 }[x.result]);
/**
 * For traffic: on the air, open to all, and first those the operator has worked. The same pair of frequencies twice
 * within 20 km is taken for one repeater under two entries, and the better entry stays.
 */
export function forTraffic(items: readonly ReachItem[]): ReachItem[] {
  const out: ReachItem[] = [];
  for (const x of items.filter((i) => i.listedUp && !/closed|private/i.test(i.restriction)).sort((a, b) => place(a) - place(b) || a.km - b.km)) {
    const same = out.findIndex((o) => Math.abs(o.outMhz - x.outMhz) < 0.0005 && Math.abs(o.inMhz - x.inMhz) < 0.0005 && isAnalog(o.mode) === isAnalog(x.mode) && distanceKm(o, x) <= 20);
    if (same < 0) out.push(x);
    else if (x.call !== out[same].call && !out[same].also.includes(x.call)) out[same] = { ...out[same], also: [...out[same].also, x.call] };
  }
  return out;
}

// --- Nets and the Internet --------------------------------------------------------------------------
/** Running nets, then those of the next 24 hours, then those that meet only when activated. */
export const nextNets = (list: readonly NetLine[], now: number): NetLine[] =>
  list.filter((n) => n.start === null || (Number.isFinite(n.start) && Number.isFinite(n.end) && n.end! > now && n.start < now + 24 * HOUR)).sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity) || a.name.localeCompare(b.name));
/** Judged from what the program's own requests met in the last 10 minutes. An error page still means the network works. */
export function internetState(feeds: readonly { ok: boolean; at: number; error?: string }[], now: number): Internet {
  const recent = feeds.filter((f) => now - f.at < 10 * MIN && f.at <= now);
  const reached = (f: { ok: boolean; error?: string }) => f.ok || !/^fetch failed|timeout|timed out|abort/i.test(f.error ?? '');
  const good = recent.filter(reached).map((f) => f.at);
  const last = good.length ? Math.max(...good) : null;
  const failed = recent.filter((f) => !reached(f) && f.at > (last ?? 0));
  if (failed.length >= 2) return { state: 'down', at: Math.max(...failed.map((f) => f.at)) };
  return last === null ? { state: 'unknown', at: null } : { state: 'working', at: last };
}
