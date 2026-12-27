// Compares the stations on the air with the log: which would give a new country, US state or grid, and how
// sure that is. Pure: it reads no clock, file or setting of its own.
import { D, EARTH_KM, fromGrid, wrapLon, type LatLon } from './geo.ts';
import { isPortable, type Country } from './cty.ts';
import type { Finding } from './notices.ts';
import type { Settings } from './features/dxneeded.ts';

export type Kind = 'country' | 'state' | 'grid';
/**
 * reported   the station or its park says so
 * likely     follows from the callsign or a grid
 * log        the state you logged for this call before
 * possible   one of several
 * uncertain  two sources disagree
 */
export type Grade = 'reported' | 'likely' | 'log' | 'possible' | 'uncertain';
export type Need = { kind: Kind; value: string; grade: Grade; why: string; /** Worked before, but not confirmed. */ worked: boolean };
export type Open = { state: 'here' | 'nearby' | 'predicted' | 'no' | 'unknown'; text: string };
export type NeededItem = {
  call: string; mhz: number; band: string; mode: string; info: string; time: number; needs: Need[]; open: Open;
  /** Empty, or why your licence may not cover the frequency. */
  licence: string;
  lat: number | null; lon: number | null; source: string;
};
export type NeededReply = {
  ready: boolean; reason: string;
  log: { contacts: number; countries: number; states: number; grids: number; /** Contacts whose country came from the call or the name. */ estimated: number };
  ctyDate: string; items: NeededItem[]; sources: { name: string; ok: boolean; at: number | null }[];
};
export const NO_LOG = 'Import your log to see what you need.';
export const OUTSIDE = 'Outside your segment; it may listen elsewhere';
/** The services that list stations on the air. WSJT-X hears only one band, so it cannot stand in for them. */
const SPOT_SOURCES = ['DX Summit cluster', 'Parks on the Air', 'PSK Reporter'];
/** Why a list without a needed station does not mean that there is none, or ''. */
export const unread = (sources: NeededReply['sources']): string => {
  const names = sources.filter((s) => !s.ok && SPOT_SOURCES.includes(s.name)).map((s) => s.name);
  return names.length ? names.join(', ') + ' could not be read' : '';
};

/** Countries whose contacts count for US states. */
const US = [291, 6, 110];
export const STATES = 'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
export const stateId = (s: string): string | null => { const x = s.trim().toUpperCase(); return x === 'DC' ? 'MD' : STATES.includes(x) ? x : null; };
/** The first four characters of a locator. RR73 is how a contact ends, not a place. */
export const grid4 = (g: unknown): string | null => { const s = String(g ?? '').trim().toUpperCase(); return s.length >= 4 && fromGrid(s) && !s.startsWith('RR73') ? s.slice(0, 4) : null; };

// --- The log ----------------------------------------------------------------------------------------
type Contact = { call: string; country: string; dxcc: number | null; state: string; grid: string; vucc: string[]; confirmed: string[] };
type Got = { confirmed: boolean; /** Confirmations that do not count for awards. */ other: string[] };
export type LogSummary = { contacts: number; estimated: number; country: Map<number, Got>; state: Map<string, Got>; grid: Map<string, Got>; stateOf: Map<string, string> };
/** The state of a grid that lies in one state only, or null. */
function stateOfGrid(grid: string, ref: StateRef): string | null {
  const list = ref.grids[grid4(grid) ?? ''] ?? [];
  const found = list.length > 1 ? statesOfGrid(grid, ref) : list;
  return found.length === 1 ? found[0] : null;
}
export type Lookup = { entityOf(call: string): Country | null; /** Country number of a name, if it is clear. */ byName(name: string): number | null };

export function readLog(contacts: readonly Contact[], credits: readonly { dxcc: number }[], ref: Lookup & StateRef): LogSummary {
  const out: LogSummary = { contacts: contacts.length, estimated: 0, country: new Map(), state: new Map(), grid: new Map(), stateOf: new Map() };
  const add = <K,>(m: Map<K, Got>, k: K, c: readonly string[]) => {
    const g = m.get(k) ?? { confirmed: false, other: [] };
    if (c.some((x) => ['lotw', 'card', 'credit'].includes(x))) g.confirmed = true;
    for (const x of c) if ((x === 'eqsl' || x === 'qrz') && !g.other.includes(x)) g.other.push(x);
    m.set(k, g);
  };
  const byGrid = new Set<string>();
  for (const q of contacts) {
    const dxcc = q.dxcc ?? ref.entityOf(q.call)?.dxcc ?? ref.byName(q.country);
    if (!q.dxcc && dxcc) out.estimated++;
    if (dxcc) add(out.country, dxcc, q.confirmed);
    const state = dxcc && US.includes(dxcc) ? stateId(q.state) ?? (dxcc === 6 ? 'AK' : dxcc === 110 ? 'HI' : null) : null;
    if (state) { add(out.state, state, q.confirmed); if (!out.stateOf.has(q.call)) out.stateOf.set(q.call, state); }
    // WSJT-X and N1MM give no state. A state worked out from the grid counts as worked, but never as confirmed.
    else if (dxcc && US.includes(dxcc) && !q.state.trim() && q.grid) byGrid.add(q.grid.trim().toUpperCase());
    for (const g of new Set([q.grid, ...q.vucc].map(grid4))) if (g) add(out.grid, g, q.confirmed);
  }
  for (const g of byGrid) { const s = stateOfGrid(g, ref); if (s && !out.state.has(s)) add(out.state, s, []); }
  // A credit names a country only, so it says nothing about a state or grid.
  for (const c of credits) if (c.dxcc) add(out.country, c.dxcc, ['credit']);
  return out;
}

// --- Where a station is -----------------------------------------------------------------------------
export type Shapes = Record<string, [number, number][][]>;
/** The states that hold this point or come within km of it. */
export function statesNear(p: LatLon, km: number, shapes: Shapes): string[] {
  const x = (lon: number) => wrapLon(lon - p.lon) * D * EARTH_KM * Math.cos(p.lat * D);
  const y = (lat: number) => (lat - p.lat) * D * EARTH_KM;
  return Object.keys(shapes).filter((id) => {
    let odd = false;
    for (const ring of shapes[id]) for (let i = 1; i < ring.length; i++) {
      const [ax, ay, bx, by] = [x(ring[i - 1][0]), y(ring[i - 1][1]), x(ring[i][0]), y(ring[i][1])];
      if (Math.abs(ax - bx) > 10000) continue; // the far side of the Earth
      const len = (bx - ax) ** 2 + (by - ay) ** 2;
      const t = len ? Math.max(0, Math.min(1, -(ax * (bx - ax) + ay * (by - ay)) / len)) : 0;
      if (Math.hypot(ax + t * (bx - ax), ay + t * (by - ay)) <= km) return true;
      if (ay > 0 !== by > 0 && 0 < ax + (-ay * (bx - ax)) / (by - ay)) odd = !odd;
    }
    return odd;
  });
}
export type StateRef = { grids: Record<string, string[]>; shapes: Shapes };
/** A grid square of six characters reaches about 4 km from its middle, and must be 10 km from any other state. */
export function statesOfGrid(grid: string, ref: StateRef): string[] {
  const four = grid4(grid);
  if (!four) return [];
  const at = grid.trim().length >= 6 ? fromGrid(grid) : null;
  const near = at ? statesNear(at, 14, ref.shapes) : [];
  return near.length ? near : ref.grids[four] ?? [];
}
/** States from a park location such as US-ME or US-NH,US-VT. */
export const statesOfPark = (where: string): string[] => [...new Set(where.split(',').flatMap((x) => { const s = /^\s*US-([A-Z]{2})\s*$/i.exec(x); return (s && stateId(s[1])) || []; }))];

/** Countries that share grid squares with a US state: Canada, Mexico, Kure and Midway. */
const NEXT_TO_US = [1, 50, 138, 174];
/** Does this grid contradict the country of the call? Only the grids of US states are known here, so only those can tell. */
export function gridElsewhere(dxcc: number, grid: string, ref: StateRef): boolean {
  const states = ref.grids[grid4(grid) ?? ''];
  if (!grid4(grid)) return false;
  if (!states?.length) return US.includes(dxcc);
  return !NEXT_TO_US.includes(dxcc) && !states.some((s) => (s === 'AK' ? 6 : s === 'HI' ? 110 : 291) === dxcc);
}

// --- Stations on the air ----------------------------------------------------------------------------
export type Sighting = {
  call: string; mhz: number; band: string; mode: string; info: string; time: number; source: string;
  lat: number | null; lon: number | null;
  /** The position is only the middle of the country. */
  centre?: boolean;
  grid?: string; gridGrade?: 'reported' | 'likely' | 'possible';
  /** States of the park. */
  park?: string[];
  /** The country the source itself gives, if it is clear. */
  dxcc?: number | null;
};
const MODE = /\b(FT8|FT4|CW|SSB|USB|LSB|RTTY|PSK31|PSK63|JS8|Q65|MSK144|JT65|JT9|FST4)\b/i;
export const modeIn = (text: string) => { const m = MODE.exec(text)?.[1].toUpperCase() ?? ''; return m === 'USB' || m === 'LSB' ? 'SSB' : m; };
/** The call that sent a WSJT-X message. */
export function senderOf(message: string): string | null {
  const w = message.toUpperCase().replace(/[<>]/g, '').trim().split(/\s+/);
  const c = w[0] === 'CQ' ? w.slice(1, 4).find(isStation) : w[1];
  return c && isStation(c) ? c : null;
}
const isStation = (c: string) => /^(?=.*\d)(?=.*[A-Z])[A-Z0-9/]{3,15}$/.test(c) && !/^(RR73|R?[+-]\d+|[A-R]{2}\d\d)$/.test(c);
const ORDER: Grade[] = ['reported', 'likely', 'log', 'possible', 'uncertain'];
const RANK: Record<Kind, number> = { country: 3, state: 2, grid: 1 };
const either = (l: readonly string[]) => (l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' or ' + l.at(-1));

export type NeedsInput = {
  sightings: readonly Sighting[]; log: LogSummary; basis: Settings['basis']; self: string; now: number; maxAgeMs: number;
  ref: Lookup & StateRef;
};
/** One entry for each station and band that would give something new, most wanted first. */
export function findNeeds(o: NeedsInput): Omit<NeededItem, 'open' | 'licence'>[] {
  const groups = new Map<string, Sighting[]>();
  const base = (c: string) => c.split('/').reduce((a, b) => (b.length > a.length ? b : a), '');
  for (const raw of o.sightings) {
    const s = { ...raw, call: String(raw.call ?? '').trim().toUpperCase() };
    // A clock that is a little off is no reason to drop a spot, but a time far ahead is wrong.
    if (!isStation(s.call) || base(s.call) === base(o.self) || !s.band || !(s.mhz > 0) || !(o.now - s.time <= o.maxAgeMs) || s.time - o.now > 5 * 60000) continue;
    if (/^(WSPR|FST4W)/i.test(s.mode)) continue;
    s.time = Math.min(s.time, o.now);
    const k = s.call + '|' + s.band;
    const g = groups.get(k);
    if (g) g.push(s); else groups.set(k, [s]);
  }
  const tail = (g: Got | undefined) => (!g ? 'not in your log' : 'worked but not confirmed' + (g.other.length ? ', except by ' + g.other.map((x) => (x === 'eqsl' ? 'eQSL' : 'QRZ')).join(' and ') : ''));
  const wanted = (g: Got | undefined) => !g || (o.basis === 'confirmed' && !g.confirmed);
  const out: Omit<NeededItem, 'open' | 'licence'>[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => b.time - a.time);
    const [top] = list;
    if (/\bQRT\b/i.test(top.info)) continue;
    const { call, band } = top;
    const needs: Need[] = [];
    const entity = o.ref.entityOf(call);
    const doubt = !!entity && list.some((s) => s.dxcc && s.dxcc !== entity.dxcc);
    const portable = isPortable(call);
    // PSK Reporter can give the home location, which says nothing about a portable call.
    const off = entity && list.find((s) => s.grid && (s.gridGrade === 'reported' || ((s.gridGrade ?? 'likely') === 'likely' && !portable)) && gridElsewhere(entity.dxcc, s.grid, o.ref));
    if (entity && wanted(o.log.country.get(entity.dxcc))) {
      const got = o.log.country.get(entity.dxcc);
      needs.push({ kind: 'country', value: entity.name, grade: doubt || off ? 'uncertain' : 'likely', worked: !!got,
        why: (entity.how === 'exact' ? 'From the list of special callsigns' : 'From the callsign prefix') + '; ' + tail(got) + (doubt ? '. Country uncertain: another source disagrees' : off ? '. Country uncertain: the station reports grid ' + off.grid + ', which is elsewhere' : '') });
    }
    const lower = (g: 'reported' | 'likely' | 'possible') => (portable && g !== 'reported' ? 'possible' : g);

    let state: { list: string[]; grade: Grade; from: string } | null = null;
    const offer = (list: string[], grade: Grade, from: string) => { if (list.length && (!state || ORDER.indexOf(grade) < ORDER.indexOf(state.grade))) state = { list, grade, from }; };
    for (const s of list) if (s.park?.length) offer(s.park, s.park.length > 1 ? 'possible' : 'reported', s.park.length > 1 ? 'The park is in several states' : 'From the park');
    if (entity && US.includes(entity.dxcc)) {
      for (const s of list) if (s.grid) {
        const st = statesOfGrid(s.grid, o.ref);
        offer(st, st.length > 1 || doubt ? 'possible' : lower('likely'), 'From grid ' + s.grid + (s.source === 'PSK Reporter' ? ' (reported, may be the home location)' : ''));
      }
      const before = o.log.stateOf.get(call);
      if (before && !portable && (!state || (state as { list: string[] }).list.includes(before))) offer([before], 'log', 'From your log');
    }
    const st = state as { list: string[]; grade: Grade; from: string } | null;
    if (st) {
      const lack = st.list.filter((x) => wanted(o.log.state.get(x)));
      if (lack.length) needs.push({ kind: 'state', value: either(st.list), grade: st.grade, worked: lack.every((x) => o.log.state.has(x)),
        why: st.from + '; ' + (st.list.length > 1 ? either(lack) + ' ' : '') + tail(o.log.state.get(lack[0])) });
    }

    const grids = list.flatMap((s) => { const g = grid4(s.grid); return g ? [{ g, grade: lower(s.gridGrade ?? 'likely') as Grade, s }] : []; }).sort((a, b) => ORDER.indexOf(a.grade) - ORDER.indexOf(b.grade));
    const g = grids[0];
    if (g && wanted(o.log.grid.get(g.g))) needs.push({ kind: 'grid', value: g.g, grade: g.grade, worked: o.log.grid.has(g.g),
      why: (g.s.source === 'PSK Reporter' ? 'Grid reported, may be the home location' : g.s.source === 'WSJT-X' ? 'Grid sent by the station' : 'From the park\'s position') + '; ' + tail(o.log.grid.get(g.g)) });
    if (!needs.length) continue;
    const at = list.find((s) => s.lat !== null && s.lon !== null && !s.centre) ?? list.find((s) => s.lat !== null && s.lon !== null);
    const mode = top.mode || modeIn(top.info);
    out.push({ call, mhz: top.mhz, band, mode, info: top.info, time: top.time, needs, lat: at?.lat ?? null, lon: at?.lon ?? null, source: [...new Set(list.map((s) => s.source))].join(', ') });
  }
  const weight = (i: { needs: Need[] }) => Math.max(...i.needs.map((n) => RANK[n.kind] * 10 - ORDER.indexOf(n.grade)));
  return out.sort((a, b) => weight(b) - weight(a) || b.time - a.time);
}

// --- Alerts -----------------------------------------------------------------------------------------
export const isOpen = (o: Open) => o.state === 'here' || o.state === 'nearby' || o.state === 'predicted';
export const needTitle = (n: Need) => (n.grade === 'possible' ? 'Possible new ' + n.kind : n.worked ? (n.kind === 'country' ? 'Country' : n.kind === 'state' ? 'State' : 'Grid') + ' to confirm' : 'New ' + n.kind) + ': ' + n.value;
export function findingsOf(items: readonly NeededItem[], s: Settings, now: number): Finding[] {
  const out = new Map<string, Finding>();
  for (const i of items) {
    const ends = i.time + s.maxSpotMinutes * 60000;
    if (!isOpen(i.open) || ends <= now || (s.licenceOnly && i.licence)) continue;
    // One alert for a station, for the best thing it would give.
    const n = i.needs.filter((x) => s.kinds.includes(x.kind) && (x.grade === 'reported' || x.grade === 'likely') && (x.kind !== 'grid' || (s.gridBands as string[]).includes(i.band)))
      .sort((a, b) => RANK[b.kind] - RANK[a.kind])[0];
    if (!n) continue;
    const key = n.kind + ':' + n.value + ':' + i.band;
    if ((out.get(key)?.observedAt ?? -1) >= i.time) continue;
    out.set(key, {
      key, rank: RANK[n.kind], level: 'notice', title: needTitle(n) + ' on ' + i.band,
      body: i.call + ' on ' + i.mhz.toFixed(4) + ' MHz' + (i.mode ? ' ' + i.mode : '') + ', spotted at ' + new Date(i.time).toISOString().slice(11, 16) + ' UTC.' + (i.licence ? ' ' + i.licence + '.' : ''),
      why: n.why + '. ' + i.open.text + '.', source: i.source, observedAt: i.time, expiresAt: ends,
      ...(i.lat !== null && i.lon !== null ? { lat: i.lat, lon: i.lon } : {}), mhz: i.mhz, mode: i.mode,
    });
  }
  return [...out.values()];
}
