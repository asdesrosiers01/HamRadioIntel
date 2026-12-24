// Polite upstream access: every feed is cached in memory and on disk, concurrent requests share one
// fetch, and if a source is down the last good copy is served and marked stale.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const DATA_DIR = path.resolve(process.env.HRI_DATA_DIR ?? 'data');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
export const USER_AGENT = 'HamRadioIntel/0.1 (open-source amateur radio dashboard)';

export type Status = { feed: string; ok: boolean; at: number; lastGood: number | null; error?: string };
type Entry = { at: number; body: string; type: string };
const memory = new Map<string, Entry>();
const inflight = new Map<string, Promise<Entry>>();
const failedAt = new Map<string, number>();
const status = new Map<string, Status>();
export const feedStatus = () => [...status.values()].sort((a, b) => a.feed.localeCompare(b.feed));

const fileFor = (key: string) => path.join(CACHE_DIR, createHash('sha1').update(key).digest('hex') + '.json');
const MAX_ENTRIES = 300;

function remember(key: string, e: Entry) {
  memory.delete(key);
  memory.set(key, e);
  if (memory.size > MAX_ENTRIES) memory.delete(memory.keys().next().value!);
}

export type FetchOptions = { feed: string; ttl: number; binary?: boolean; timeout?: number; disk?: boolean };

async function load(url: string, o: FetchOptions): Promise<Entry> {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(o.timeout ?? 30000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const type = res.headers.get('content-type') ?? '';
  const body = o.binary ? Buffer.from(await res.arrayBuffer()).toString('base64') : await res.text();
  return { at: Date.now(), body, type };
}

export async function cached(url: string, o: FetchOptions): Promise<Entry & { stale: boolean }> {
  let hit = memory.get(url);
  if (!hit && o.disk !== false) {
    try {
      hit = JSON.parse(await readFile(fileFor(url), 'utf8')) as Entry;
      remember(url, hit);
    } catch { /* not cached yet */ }
  }
  if (hit && Date.now() - hit.at < o.ttl * 1000) {
    if (!status.has(o.feed)) status.set(o.feed, { feed: o.feed, ok: true, at: hit.at, lastGood: hit.at });
    return { ...hit, stale: false };
  }
  // After a failure wait a minute before asking the source again.
  if (Date.now() - (failedAt.get(url) ?? 0) < 60000) {
    if (hit) return { ...hit, stale: true };
    throw new Error(o.feed + ' is unavailable: ' + (status.get(o.feed)?.error ?? 'recent failure'));
  }
  let job = inflight.get(url);
  if (!job) {
    job = load(url, o).finally(() => inflight.delete(url));
    inflight.set(url, job);
  }
  try {
    const fresh = await job;
    remember(url, fresh);
    failedAt.delete(url);
    status.set(o.feed, { feed: o.feed, ok: true, at: fresh.at, lastGood: fresh.at });
    if (o.disk !== false) {
      const f = fileFor(url);
      await mkdir(CACHE_DIR, { recursive: true });
      const tmp = f + '.' + Math.random().toString(36).slice(2);
      await writeFile(tmp, JSON.stringify(fresh)).then(() => rename(tmp, f)).catch(() => {});
    }
    return { ...fresh, stale: false };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    failedAt.set(url, Date.now());
    status.set(o.feed, { feed: o.feed, ok: false, at: Date.now(), lastGood: hit?.at ?? null, error });
    if (hit) return { ...hit, stale: true };
    throw new Error(o.feed + ' is unavailable: ' + error);
  }
}

export async function json<T = any>(url: string, o: FetchOptions): Promise<T> {
  const text = (await cached(url, o)).body;
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as T;
}
export const text = async (url: string, o: FetchOptions) => (await cached(url, o)).body;

/** Memoise an expensive derived result. */
const derived = new Map<string, { at: number; value: Promise<unknown> }>();
export function memo<T>(key: string, ttl: number, make: () => Promise<T>): Promise<T> {
  const hit = derived.get(key);
  if (hit && Date.now() - hit.at < ttl * 1000) return hit.value as Promise<T>;
  const value = make();
  derived.set(key, { at: Date.now(), value });
  if (derived.size > 200) derived.delete(derived.keys().next().value!);
  value.catch(() => derived.delete(key));
  return value;
}
export const clearDerived = () => derived.clear();
