// Reads weather and amateur balloons from SondeHub (data CC BY-SA 2.0). OFF unless the owner turns it on.
// UNTESTED against the live service: written from its documents and tried only with made-up data.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Phase, Settings } from '../../../shared/features/balloons.ts';
import { distanceKm, type LatLon } from '../../../shared/geo.ts';
import { atomicWrite, USER_AGENT } from '../../cache.ts';
import type { LinkState } from '../../core/links.ts';
import { Blocked, type LinkApi } from '../../core/supervise.ts';
import { BREAK_MS } from './rule.ts';
import { MAX_MESSAGE, Refused, runMqtt, webSocket, type Client, type Transport } from './mqtt.ts';

const API = 'https://api.v2.sondehub.org/sondes';
const MIN = 60000;
/** Neither request is made more often than this, even after a restart. */
export const ONCE_MS = 30 * MIN;
const BUSY_MS = 10 * MIN;
const QUIET_MS = 10 * MIN;
/** A balloon not heard for this long is forgotten. */
export const GONE_MS = 60 * MIN;
export const MAX_WATCHED = 50;
const MAX_FLIGHTS = 500;
const MAX_TRACK = 200;
const TRACK_MS = MIN;

export type Flight = LatLon & {
  id: string; kind: 'radiosonde' | 'amateur' | 'aprs'; altM: number | null; climbMs: number | null; mhz: number | null; type: string; time: number;
  peakM: number; landed: boolean; track: [number, number][]; trackAt: number; landing: (LatLon & { time: number | null }) | null;
};
export type Frame = Pick<Flight, 'id' | 'kind' | 'lat' | 'lon' | 'altM' | 'climbMs' | 'mhz' | 'type' | 'time'>;

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** A number inside the limits, or null. Senders use values such as -9999 for "not known". */
const num = (v: unknown, lo: number, hi: number) => { const n = typeof v === 'string' && v.trim() ? Number(v) : v; return typeof n === 'number' && n >= lo && n <= hi ? n : null; };
export function place(lat: unknown, lon: unknown): LatLon | null {
  const p = { lat: num(lat, -90, 90), lon: num(lon, -180, 180) };
  // 0,0 is what a receiver without a position sends.
  return p.lat === null || p.lon === null || (Math.abs(p.lat) < 0.001 && Math.abs(p.lon) < 0.001) ? null : { lat: p.lat, lon: p.lon };
}
/** Times without a zone are UTC. */
const when = (v: unknown) => (typeof v === 'string' ? Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(v) ? v : v + 'Z') : NaN);
const words = (v: unknown) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 40) : '');

/** Every usable position in a message, which holds one object, a list, or (in the start query) objects by serial. */
export function parseFrames(kind: 'radiosonde' | 'amateur', data: unknown, now: number): Frame[] {
  const list = Array.isArray(data) ? data : isObject(data) ? ('lat' in data ? [data] : Object.values(data)) : [];
  return list.flatMap((r): Frame[] => {
    if (!isObject(r)) return [];
    const id = kind === 'amateur' ? r.payload_callsign ?? r.callsign ?? r.serial : r.serial;
    const p = place(r.lat, r.lon);
    // datetime can be GPS time, which is some seconds off, so it is only used when nothing else is there.
    const time = r.time_received === undefined ? when(r.datetime) : when(r.time_received);
    if (typeof id !== 'string' || !ID.test(id) || !p || !(time > now - GONE_MS && time < now + 10 * MIN)) return [];
    return [{
      id, kind, ...p, time: Math.min(time, now), altM: num(r.alt, -500, 60000), climbMs: num(r.vel_v, -200, 200),
      mhz: num(r.tx_frequency, 1, 3000) ?? num(r.frequency, 1, 3000), type: words(r.subtype) || words(r.type),
    }];
  });
}
/** Where a balloon is expected to land. landing is null when the message is not in the documented form. */
export function parsePredictions(data: unknown): { id: string; landed: boolean; landing: Flight['landing'] }[] {
  return (Array.isArray(data) ? data : [data]).flatMap((r) => {
    if (!isObject(r) || typeof r.vehicle !== 'string' || !ID.test(r.vehicle)) return [];
    let last: unknown;
    try { const path = typeof r.data === 'string' ? JSON.parse(r.data) : null; last = Array.isArray(path) ? path.at(-1) : null; } catch { /* shown without a prediction */ }
    const p = isObject(last) ? place(last.lat, last.lon) : null;
    const s = isObject(last) ? num(last.time, 1e9, 1e10) : null;
    return [{ id: r.vehicle, landed: r.landed === true || r.landed === 1, landing: p && { ...p, time: s === null ? null : s * 1000 } }];
  });
}

/** Take a newer position into the list. Returns false if it was not newer. */
export function follow(flights: Map<string, Flight>, f: Frame): boolean {
  const key = f.kind + ':' + f.id;
  const old = flights.get(key);
  if (old && f.time <= old.time) return false;
  const x: Flight = old ?? { ...f, peakM: -Infinity, landed: false, track: [], trackAt: 0, landing: null };
  Object.assign(x, f, { mhz: f.mhz ?? x.mhz, type: f.type || x.type, peakM: Math.max(x.peakM, f.altM ?? -Infinity) });
  if (f.time - x.trackAt >= TRACK_MS) { x.track.push([f.lon, f.lat]); x.trackAt = f.time; if (x.track.length >= MAX_TRACK) x.track.shift(); }
  if (!old) flights.set(key, x);
  return true;
}
export const trackOf = (f: Flight): [number, number][] => { const l = f.track.at(-1); return l && l[0] === f.lon && l[1] === f.lat ? f.track : [...f.track, [f.lon, f.lat]]; };
export function phaseOf(f: Flight): Phase {
  if (f.landed) return 'landed';
  if (f.climbMs === null) return 'unknown';
  if (Math.abs(f.climbMs) >= 0.5) return f.climbMs > 0 ? 'climbing' : 'falling';
  // Came down and lies still.
  return f.altM !== null && f.altM < 3000 && f.peakM - f.altM > 1000 ? 'landed' : 'level';
}

// --- What must survive a restart ----------------------------------------------------------------------
type Saved = { address: string; addressAt: number; queryAt: number; notBefore: number };
let queue: Promise<unknown> = Promise.resolve();
const inTurn = <T,>(job: () => Promise<T>): Promise<T> => { const p = queue.then(job, job); queue = p.catch(() => {}); return p; };
async function load(file: string): Promise<Saved> {
  let r: unknown;
  try { r = JSON.parse(await readFile(file, 'utf8')); } catch { /* first use, or damaged */ }
  const s = isObject(r) ? r : {};
  const now = Date.now();
  // A time that is still to come was saved while the clock was wrong.
  const past = (v: unknown) => num(v, 0, now) ?? 0;
  return { address: typeof s.address === 'string' && isAddress(s.address) ? s.address : '', addressAt: past(s.addressAt), queryAt: past(s.queryAt), notBefore: num(s.notBefore, 0, now + 60 * MIN) ?? 0 };
}
const isAddress = (s: string) => s.length < 8192 && /^wss:\/\/[^\s"<>]+$/.test(s);
const change = (file: string, patch: Partial<Saved>) => inTurn(async () => atomicWrite(file, JSON.stringify({ ...await load(file), ...patch })));
/** Returns 0 and notes the time if a request may be made now, or else the time when it may. Saved before the request, so a failed one counts too. */
const claim = (file: string, key: 'addressAt' | 'queryAt') => inTurn(async () => {
  const s = await load(file);
  const now = Date.now();
  if (s[key] && now - s[key] < ONCE_MS) return s[key] + ONCE_MS;
  await atomicWrite(file, JSON.stringify({ ...s, [key]: now }));
  return 0;
});
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((done, fail) => {
  const stop = () => { clearTimeout(t); fail(signal.reason); };
  const t = setTimeout(() => { signal.removeEventListener('abort', stop); done(); }, ms);
  if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
});
const hm = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export type ReaderOptions = {
  file: string;
  settings: Pick<Settings, 'watchKm' | 'amateur'>;
  /** The exact station, for distances worked out here. It is never sent. */
  here: LatLon;
  /** The rounded one, for the start query. */
  publicHere: LatLon;
  /** Kept by the caller, so that a changed setting does not lose the balloons in flight. */
  flights: Map<string, Flight>;
  link(state: LinkState, detail: string): void;
  transport?: Transport;
};
export type Reader = {
  open(signal: AbortSignal, api: LinkApi): Promise<void>;
  /** Forget silent balloons. */
  sweep(): void;
  /** since: when it stopped working, or null if it works. never: it has not worked yet. gap: balloons already in the air may be missing. */
  health(): { since: number | null; never: boolean; gap: boolean };
  watched(): string[];
};

export function createReader(o: ReaderOptions): Reader {
  const { flights } = o;
  const watched = new Set<string>();
  const clientId = 'HamRadioIntel-' + randomBytes(6).toString('hex');
  let client: Client | null = null;
  let show = () => {};
  let refused = false;
  /** The start query is wanted: at first, and after each break, because the live feed only announces new balloons. */
  let wanted = true;
  let asking = false;
  let gap = true;
  /** Since when new balloons are not heard, or null while connected. */
  let away: number | null = Date.now();
  let lastMessage = 0;
  let triedAgain = false;
  let since: number | null = Date.now();
  let never = true;

  const topics = (key: string) => {
    const [kind, id] = key.split(':');
    return kind === 'amateur' ? ['amateur/' + id, 'amateur-prediction/' + id] : ['sondes/' + id, 'prediction/' + id];
  };
  /** Watch the nearest balloons that still fly. */
  function choose() {
    const now = Date.now();
    const near: [string, number][] = [];
    for (const [key, f] of flights) {
      const km = distanceKm(o.here, f);
      if (km > o.settings.watchKm || now - f.time >= GONE_MS || (f.kind === 'amateur' && !o.settings.amateur)) flights.delete(key);
      else if (phaseOf(f) !== 'landed') near.push([key, km]);
    }
    const want = new Set(near.sort((a, b) => a[1] - b[1]).slice(0, MAX_WATCHED).map(([k]) => k));
    for (const k of watched) if (!want.has(k)) { watched.delete(k); client?.unsubscribe(topics(k)); }
    for (const k of want) if (!watched.has(k)) { watched.add(k); client?.subscribe(topics(k)); }
    show();
  }
  function hear(kind: 'radiosonde' | 'amateur', data: unknown) {
    for (const f of parseFrames(kind, data, Date.now())) {
      const known = flights.has(kind + ':' + f.id);
      if (!known && (flights.size >= MAX_FLIGHTS || distanceKm(o.here, f) > o.settings.watchKm)) continue;
      follow(flights, f);
    }
    choose();
  }
  function message(topic: string, payload: Buffer) {
    lastMessage = Date.now();
    triedAgain = false;
    since = null;
    let data: unknown;
    try { data = JSON.parse(payload.toString('utf8')); } catch { return; }
    const name = topic.split('/')[0];
    if (name === 'sondes' || name === 'sondes-new') hear('radiosonde', data);
    else if (name === 'amateur' || name === 'amateur-new') { if (o.settings.amateur) hear('amateur', data); }
    else if (name === 'prediction' || name === 'amateur-prediction') {
      for (const p of parsePredictions(data)) {
        const f = flights.get((name === 'prediction' ? 'radiosonde:' : 'amateur:') + p.id);
        if (f) { f.landing = p.landing; f.landed ||= p.landed; }
      }
      choose();
    }
  }

  async function get(url: string, signal: AbortSignal): Promise<string> {
    const r = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
    if (r.status === 403) throw new Blocked('SondeHub refused this connection. Turn it off, or ask them.');
    if (r.status === 429) {
      const h = r.headers.get('retry-after') ?? '';
      const ms = /^\d+$/.test(h.trim()) ? Number(h) * 1000 : Date.parse(h) - Date.now();
      await change(o.file, { notBefore: Date.now() + Math.min(59 * MIN, Math.max(BUSY_MS, ms || 0)) });
      throw new Busy('SondeHub asked us to wait');
    }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const body = await r.text();
    if (body.length > 8 * MAX_MESSAGE) throw new Error('The answer was too big');
    return body;
  }
  const waitUntil = (t: number, why: string, signal: AbortSignal) => { o.link('waiting', why + ' Trying again at ' + hm(t) + '.'); return pause(Math.max(0, t - Date.now()), signal); };

  /** The address to connect to. A saved one is used until it fails, and a new one is asked for at most every 30 minutes. */
  async function address(signal: AbortSignal): Promise<string> {
    for (;;) {
      const s = await load(o.file);
      if (s.address && !refused) return s.address;
      const at = await claim(o.file, 'addressAt');
      signal.throwIfAborted();
      if (!at) {
        const a = (await get(API + '/websocket', signal)).trim().replace(/^"(.*)"$/, '$1');
        if (!isAddress(a)) throw new Error('SondeHub gave no usable address');
        await change(o.file, { address: a });
        refused = false;
        return a;
      }
      // The failure may have been ours, such as no Internet, so the old address gets another chance meanwhile.
      if (s.address) return s.address;
      await waitUntil(at, 'SondeHub gives a new address only every 30 minutes.', signal);
    }
  }
  /** What is in the air now. The live feed only announces new balloons. */
  async function startQuery(signal: AbortSignal) {
    if (!wanted || asking) return;
    asking = true;
    try { await ask(signal); } finally { asking = false; }
  }
  async function ask(signal: AbortSignal) {
    if ((await load(o.file)).notBefore > Date.now() || await claim(o.file, 'queryAt')) return;
    signal.throwIfAborted();
    const { lat, lon } = o.publicHere;
    try {
      hear('radiosonde', JSON.parse(await get(API + '?lat=' + lat + '&lon=' + lon + '&distance=' + Math.round(o.settings.watchKm * 1000) + '&last=3600', signal)));
      wanted = gap = false;
      if (away !== null) away = Date.now();
    } catch (e) { if (e instanceof Blocked || e instanceof Busy || signal.aborted) throw e; /* asked again later; until then health() tells of the gap */ }
  }

  return {
    async open(signal, api) {
      const { notBefore } = await load(o.file);
      if (notBefore > Date.now()) await waitUntil(notBefore, 'SondeHub asked us to wait.', signal);
      signal.throwIfAborted();
      await startQuery(signal);
      const url = await address(signal);
      signal.throwIfAborted();
      let quiet: NodeJS.Timeout | undefined;
      try {
        await runMqtt({
          url, transport: o.transport ?? webSocket, clientId, signal, message, topics: ['sondes-new/#', ...(o.settings.amateur ? ['amateur-new/#'] : [])],
          up(c) {
            client = c;
            refused = false;
            never = false;
            since = null;
            lastMessage = Date.now();
            if (away !== null && Date.now() - away >= BREAK_MS) wanted = gap = true;
            away = null;
            show = () => {
              const silent = Date.now() - lastMessage;
              if (silent >= QUIET_MS) api.up('Connected, but nothing heard for ' + Math.round(silent / MIN) + ' minutes', 'quiet');
              else api.up('Following ' + watched.size + (watched.size === 1 ? ' balloon' : ' balloons'));
            };
            quiet = setInterval(() => {
              // Does nothing if it was answered, or was asked less than 30 minutes ago.
              startQuery(signal).then(show, (e) => { if (e instanceof Blocked) c.end(e); });
              if (Date.now() - lastMessage < QUIET_MS) return;
              // Connecting again may help once. After that, silence is only reported.
              if (!triedAgain) { triedAgain = true; return c.end(new Error('Nothing heard for 10 minutes')); }
              since ??= lastMessage;
              show();
            }, MIN);
            for (const k of watched) c.subscribe(topics(k));
            choose();
          },
        });
      } catch (e) {
        if (e instanceof Refused) refused = true;
        throw e;
      } finally {
        clearInterval(quiet);
        if (client) { wanted = true; away = Date.now(); }
        client = null;
        show = () => {};
        since ??= Date.now();
      }
    },
    sweep: choose,
    health: () => ({ since, never, gap: gap || (away !== null && Date.now() - away >= BREAK_MS) }),
    watched: () => [...watched],
  };
}
class Busy extends Error {}
