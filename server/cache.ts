// Polite upstream access: every feed is cached in memory and on disk, concurrent requests share one
// fetch, and if a source is down the last good copy is served and marked stale.
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { net } from './core/net.ts';
import { collect, note, type Stale } from './core/provenance.ts';

export const DATA_DIR = path.resolve(process.env.HRI_DATA_DIR ?? 'data');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
export const USER_AGENT = 'HamRadioIntel/0.2 (open-source amateur radio dashboard)';

/**
 * Save a whole file so that a crash leaves either the old one or the new one. Windows refuses to replace
 * a file that a virus scanner or another reader holds open, so that is retried for two seconds.
 */
export async function atomicWrite(target: string, body: string, flush = true): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  const tmp = target + '.' + process.pid + '-' + Math.random().toString(36).slice(2) + '.tmp';
  try {
    const f = await open(tmp, 'w');
    try { await f.writeFile(body); if (flush) await f.sync(); } finally { await f.close(); }
    for (const until = Date.now() + 2000; ;) {
      try { return await rename(tmp, target); } catch (e: any) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || Date.now() > until) throw e;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

export type Status = { feed: string; ok: boolean; at: number; lastGood: number | null; error?: string };
type Entry = { at: number; body: string; type: string; status?: number };
const memory = new Map<string, Entry>();
let held = 0;
const inflight = new Map<string, Promise<Entry>>();
/** net: there was no reply at all, so the source itself set no waiting time. */
const waiting = new Map<string, { until: number; error: string; net: boolean }>();
const status = new Map<string, Status>();
export const feedStatus = () => [...status.values()].sort((a, b) => a.feed.localeCompare(b.feed));

const fileFor = (key: string) => path.join(CACHE_DIR, createHash('sha1').update(key).digest('hex') + '.json');
const MAX_ENTRIES = 300;
const MAX_HELD = 64 * 1024 * 1024;
const MAX_ONE = 16 * 1024 * 1024;

function forget(key: string) {
  held -= memory.get(key)?.body.length ?? 0;
  memory.delete(key);
}
function remember(key: string, e: Entry) {
  forget(key);
  memory.set(key, e);
  held += e.body.length;
  while (memory.size > 1 && (memory.size > MAX_ENTRIES || held > MAX_HELD)) forget(memory.keys().next().value!);
}

export type FetchOptions = {
  feed: string;
  /** Seconds before the source is asked again. */
  ttl: number;
  /** The body becomes base64. */
  binary?: boolean;
  timeout?: number;
  /** false for addresses that never repeat, such as ones holding a time. */
  disk?: boolean;
  /** Runs on a new body before it replaces the good copy. If it throws, the fetch counts as failed. */
  check?: (body: string) => void;
  /** Statuses such as 404 that are an answer, not a fault. The body is then empty and status is set. */
  accept?: number[];
  /** Seconds. An older copy is not used when the source fails. */
  maxStale?: number;
};

export const WRONG_FORM = 'The reply was not in the expected form';
class FetchError extends Error {
  waitMs: number;
  net: boolean;
  constructor(message: string, waitMs = 60000, net = false) { super(message); this.waitMs = waitMs; this.net = net; }
}
const HOUR = 3600000;
function waitAfter(res: globalThis.Response): number {
  if (res.status === 403) return HOUR;
  if (res.status !== 429 && res.status !== 503) return 60000;
  const h = res.headers.get('retry-after') ?? '';
  const ms = /^\d+$/.test(h.trim()) ? Number(h) * 1000 : Date.parse(h) - Date.now();
  return Math.min(HOUR, Math.max(60000, Number.isFinite(ms) ? ms : 0));
}

const cutOff = (e: any): never => { throw new FetchError(e?.message ?? String(e), 60000, true); };
async function load(url: string, o: FetchOptions): Promise<Entry> {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(o.timeout ?? 30000) }).catch((e) => { net.seen(url, false, e); return cutOff(e); });
  net.seen(url, true);
  if (o.accept?.includes(res.status)) return { at: Date.now(), body: '', type: '', status: res.status };
  if (!res.ok) throw new FetchError('HTTP ' + res.status, waitAfter(res));
  const type = res.headers.get('content-type') ?? '';
  const body = o.binary ? Buffer.from(await res.arrayBuffer().catch(cutOff)).toString('base64') : await res.text().catch(cutOff);
  // A fault inside the check means the reply has another form. The engine's own words for that help nobody.
  try { o.check?.(body); } catch (e) { if (e instanceof SyntaxError || e instanceof TypeError || e instanceof RangeError) throw new Error(WRONG_FORM); throw e; }
  return { at: Date.now(), body, type };
}
async function fromDisk(url: string, o: FetchOptions): Promise<Entry | undefined> {
  try {
    const e = JSON.parse(await readFile(fileFor(url), 'utf8')) as Entry;
    if (typeof e.body !== 'string' || typeof e.at !== 'number') return undefined;
    if (!e.status) o.check?.(e.body);
    if (e.body.length <= MAX_ONE) remember(url, e);
    return e;
  } catch { return undefined; /* not cached yet, or not usable */ }
}

export async function cached(url: string, o: FetchOptions): Promise<Entry & { stale: boolean }> {
  let hit = memory.get(url) ?? (o.disk === false ? undefined : await fromDisk(url, o));
  // The clock was wrong when this was saved, so its true age is not known.
  if (hit && hit.at > Date.now()) hit = { ...hit, at: 0 };
  if (hit && Date.now() - hit.at < o.ttl * 1000) {
    if (!status.has(o.feed)) status.set(o.feed, { feed: o.feed, ok: true, at: hit.at, lastGood: hit.at });
    return { ...hit, stale: false };
  }
  const oldCopy = (error: string) => {
    if (!hit || (o.maxStale !== undefined && Date.now() - hit.at > o.maxStale * 1000)) throw new Error(o.feed + ' is unavailable: ' + error);
    note(o.feed, hit.at);
    return { ...hit, stale: true };
  };
  // After a failure, wait before asking the source again.
  const wait = waiting.get(url);
  if (wait && Date.now() < wait.until) return oldCopy(wait.error);
  let job = inflight.get(url);
  if (!job) {
    job = load(url, o).then(async (e) => {
      const big = e.body.length > MAX_ONE;
      const saved = o.disk !== false && await atomicWrite(fileFor(url), JSON.stringify(e), false).then(() => true, () => false);
      if (big && saved) forget(url); else remember(url, e);
      return e;
    }).finally(() => inflight.delete(url));
    inflight.set(url, job);
  }
  try {
    const got = await job;
    waiting.delete(url);
    status.set(o.feed, { feed: o.feed, ok: true, at: got.at, lastGood: got.at });
    return { ...got, stale: false };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    if (waiting.size > 500) for (const [k, w] of waiting) if (w.until < Date.now()) waiting.delete(k);
    waiting.set(url, { until: Date.now() + (e instanceof FetchError ? e.waitMs : 60000), error, net: e instanceof FetchError && e.net });
    status.set(o.feed, { feed: o.feed, ok: false, at: Date.now(), lastGood: hit?.at || null, error });
    return oldCopy(error);
  }
}

/** A body with its age. at is when it was fetched, or 0 if that is not known. stale means a newer copy could not be had. */
export async function fresh(url: string, o: FetchOptions): Promise<{ body: string; at: number; stale: boolean; status: number }> {
  const e = await cached(url, o);
  return { body: e.body, at: e.at, stale: e.stale, status: e.status ?? 200 };
}
export const parseJson = <T = any>(body: string): T => JSON.parse(body.charCodeAt(0) === 0xfeff ? body.slice(1) : body) as T;
/**
 * For files that hold private data. JSON.parse quotes part of the text in some of its errors, and errors end
 * up on the page, in logs and in bug reports, so this one names only the line.
 */
export function parsePrivate<T = any>(body: string): T {
  const failure = (s: string): string => { try { parseJson(s); return ''; } catch (e: any) { return String(e.message); } };
  try { return parseJson<T>(body); } catch (e: any) {
    const line = /\(line (\d+) column \d+\)/.exec(e.message)?.[1];
    if (line) throw new Error('it is not valid JSON, near line ' + line);
    if (!/^Unexpected token/.test(e.message)) throw new Error('it is not valid JSON' + (/end of JSON/.test(e.message) ? ', and seems to be cut short' : ''));
    // This error gives no position. The start of the text gives the same error only once it reaches the fault.
    let [good, bad] = [0, body.length];
    while (bad - good > 1) { const m = (good + bad) >> 1; if (/^Unexpected token/.test(failure(body.slice(0, m)))) bad = m; else good = m; }
    throw new Error('it is not valid JSON, near line ' + body.slice(0, bad).split('\n').length);
  }
}
/** Like json(), with the age. */
export async function freshJson<T = any>(url: string, o: FetchOptions): Promise<{ data: T; at: number; stale: boolean }> {
  const e = await cached(url, { ...o, check: (b) => { parseJson(b); o.check?.(b); } });
  return { data: parseJson<T>(e.body), at: e.at, stale: e.stale };
}
/** For check: the reply must be a list of objects. Valid JSON in another form must not replace good data. */
export const isList = (body: string) => { const v = parseJson(body); if (!Array.isArray(v) || !v.every((x) => x && typeof x === 'object')) throw new Error(WRONG_FORM); };
const must = (ok: unknown) => { if (!ok) throw new Error(WRONG_FORM); };
/** For check: a list of objects, of which the first has these keys. least is 1 where an empty list cannot be right. */
export const listWith = (keys: readonly string[], least = 0) => (body: string) => { isList(body); const v = parseJson<object[]>(body); must(v.length >= least && (!v.length || keys.every((k) => k in v[0]))); };
/** For check: an object that holds a list of objects under this key. */
export const holds = (key: string, least = 0) => (body: string) => { const v = parseJson(body)?.[key]; must(Array.isArray(v) && v.length >= least && v.every((x) => x && typeof x === 'object')); };
export const matches = (re: RegExp) => (body: string) => must(re.test(body));
/** For check, on base64: a whole PNG file, and the start of a JPEG file. */
export const isPng = (body: string) => must(body.startsWith('iVBORw0KGgo') && Buffer.from(body.slice(-24), 'base64').includes('IEND'));
export const isJpeg = (body: string) => must(body.startsWith('/9j/'));
export const json = async <T = any>(url: string, o: FetchOptions): Promise<T> => (await freshJson<T>(url, o)).data;
export const text = async (url: string, o: FetchOptions) => (await cached(url, o)).body;

const DAY = 86400000;
/** Delete cache files not written for 120 days, then the oldest until the rest fit in 500 MB. */
export async function pruneCache(maxBytes = 500 * 1024 * 1024, maxDays = 120): Promise<number> {
  const names = (await readdir(CACHE_DIR).catch(() => [] as string[])).filter((n) => /^[0-9a-f]{40}\.json/.test(n));
  const files: { f: string; at: number; size: number }[] = [];
  for (const n of names) {
    const f = path.join(CACHE_DIR, n);
    const s = await stat(f).catch(() => null);
    if (s) files.push({ f, at: s.mtimeMs, size: s.size });
  }
  files.sort((a, b) => a.at - b.at);
  let total = files.reduce((t, x) => t + x.size, 0);
  let gone = 0;
  for (const x of files) {
    const left = x.f.endsWith('.json') ? maxDays * DAY : DAY; // half-written files
    if (Date.now() - x.at < left && total <= maxBytes) continue;
    await rm(x.f, { force: true }).then(() => { gone++; total -= x.size; }, () => {});
  }
  return gone;
}

/** A result made from an old copy is made again after this many seconds, so that it does not outlive the fault. */
const STALE_TTL = 300;
type Derived = { at: number; job: Promise<{ value: unknown; stale: Stale }>; old: boolean };
const derived = new Map<string, Derived>();
let recoveries = 0;
/** Memoise an expensive derived result. Each caller is told which old copies went into it. */
export function memo<T>(key: string, ttl: number, make: () => Promise<T>): Promise<T> {
  const hit = derived.get(key);
  const age = hit ? Date.now() - hit.at : -1;
  // Below zero, the clock was set back and the true age is not known.
  if (hit && age >= 0 && age < (hit.old ? Math.min(ttl, STALE_TTL) : ttl) * 1000) return told(hit) as Promise<T>;
  const mine: Derived = { at: Date.now(), job: collect(make), old: false };
  const started = recoveries;
  derived.set(key, mine);
  if (derived.size > 200) derived.delete(derived.keys().next().value!);
  const drop = () => { if (derived.get(key) === mine) derived.delete(key); };
  // If the network came back meanwhile, what was made from old copies is already out of date.
  mine.job.then((r) => { mine.old = r.stale.size > 0; if (mine.old && started !== recoveries) drop(); }, drop);
  return told(mine) as Promise<T>;
}
const told = (d: Derived) => d.job.then((r) => { for (const [feed, at] of r.stale) note(feed, at); return r.value; });

// The network is back: ask again at once where only the network had failed. A wait set by a source itself stays.
net.onChange((s, before) => {
  if (s.state !== 'online' || before !== 'offline') return;
  recoveries++;
  for (const [url, w] of waiting) if (w.net) waiting.delete(url);
  for (const [key, d] of derived) if (d.old) derived.delete(key);
});
export const clearDerived = () => derived.clear();
