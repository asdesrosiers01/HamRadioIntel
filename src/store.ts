import { useEffect, useMemo, useSyncExternalStore, useState, useCallback } from 'react';
import type { Station, StationBasics } from '../shared/types.ts';
import type { Mode } from '../shared/bands.ts';
import type { NoticesReply, Popup } from '../shared/notices.ts';
import type { Values } from '../shared/sections.ts';
import { planTune, type Licence } from '../shared/privileges.ts';
import type { SlotId } from './features/types.ts';
import { routeKey, type LayerAge, type Reply, type StaleList } from '../shared/ages.ts';
import type { NetState } from '../shared/net.ts';
import type { Job, OfflineState, Pack } from '../shared/features/offline.ts';

/** What was last heard from each address, for the age of the layers drawn from it. */
export const replies = new Map<string, Reply>();
const staleOf = (r: Response): StaleList => { try { return JSON.parse(r.headers.get('X-HRI-Stale') ?? '[]'); } catch { return []; } };
let contact = 0;
/** Any answer from the program, also a refusal, shows that it is there. */
function answered() {
  contact = Date.now();
  if (!state.lost) return;
  setState({ lost: null });
  back();
}
const unanswered = () => { if (!state.lost) setState({ lost: { since: Date.now(), contact } }); };
/** Functions to call when the program or the Internet can be reached again. */
export const onBack = new Set<() => void>();
const back = () => { for (const f of [...onBack]) try { f(); } catch (e) { console.error('A listener failed', e); } };

export const api = async <T = any>(path: string, init?: RequestInit): Promise<T> => (await read<T>(path, init)).data;
async function read<T>(path: string, init?: RequestInit): Promise<{ data: T; stale: StaleList }> {
  const key = init?.method && init.method !== 'GET' ? '' : routeKey(path);
  try {
    const got = await ask<T>(path, init);
    if (key) replies.set(key, { at: Date.now(), stale: got.stale, failed: false });
    return got;
  } catch (e) {
    if (key) replies.set(key, { ...(replies.get(key) ?? { at: null, stale: [] }), failed: true });
    throw e;
  }
}
async function ask<T>(path: string, init?: RequestInit): Promise<{ data: T; stale: StaleList }> {
  const r = await fetch('/api/' + path, init).catch((e) => { unanswered(); throw e; });
  answered();
  const body = await r.json().catch(() => ({ error: 'HTTP ' + r.status }));
  if (r.status === 401) dispatchEvent(new Event('hri-login'));
  if (!r.ok) throw new Error(body.error ?? 'HTTP ' + r.status);
  return { data: body as T, stale: staleOf(r) };
}
export const send = (path: string, method: 'PUT' | 'POST', body: unknown) =>
  api(path, { method, headers: { 'Content-Type': 'application/json', 'X-HRI': '1' }, body: JSON.stringify(body) });

export type LayerStatus = { state: 'loading' | 'ok' | 'empty' | 'partial' | 'error'; note?: string; /** Set when old data is used. hidden: it was too old to draw. */ age?: LayerAge & { hidden: boolean } };
export type Decode = { time: number; snr: number; message: string; mhz: number | null; call: string | null; lat: number | null; lon: number | null };
export type Toast = { id: number; text: string; title?: string; urgent?: boolean };
export type State = {
  /** Without its settings, so that saving a section does not look like a change of station. */
  station: StationBasics | null;
  settings: Station['settings'];
  /** Problems found in the settings file. */
  warnings: string[];
  configured: boolean;
  tab: SlotId;
  /** The side panel is open. */
  side: boolean;
  notices: NoticesReply | null;
  layers: Record<string, boolean>;
  status: Record<string, LayerStatus>;
  opacity: Record<string, number>;
  base: 'dark' | 'earth' | 'streets' | 'saved';
  globe: boolean;
  wall: boolean;
  band: string;
  vband: string;
  mode: Mode;
  equipment: any;
  decodes: Decode[];
  packets: any[];
  toasts: Toast[];
  /** Whether the program can reach the Internet. */
  net: NetState | null;
  /** Map areas saved on the computer of the program, and the one being saved. */
  packs: Pack[];
  job: Job | null;
  /** Set while the program does not answer this page. contact is 0 if it never did. */
  lost: { since: number; contact: number } | null;
};
const KEY = 'hri-view';
const DEFAULTS = { night: true, sunmoon: true, station: true, pota: true, dx: true, iss: true, borders: true };
let saved: any = {};
try { saved = JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { /* first visit */ }

let state: State = {
  station: null, settings: {}, warnings: [], configured: true, tab: 'now', side: innerWidth > 1000, notices: null, layers: saved.layers ?? DEFAULTS, status: {}, opacity: saved.opacity ?? {},
  base: saved.base ?? 'dark', globe: saved.globe ?? false, wall: false, band: saved.band ?? '20m', vband: saved.vband ?? '2m', mode: saved.mode ?? 'FT8',
  equipment: {}, decodes: [], packets: [], toasts: [], net: null, packs: [], job: null, lost: null,
};
const subs = new Set<() => void>();
export const getState = () => state;
export function setState(p: Partial<State>) {
  state = { ...state, ...p };
  if (p.layers || p.base || p.band || p.vband || p.mode || p.opacity || p.globe !== undefined) {
    const { layers, base, globe, band, vband, mode, opacity } = state;
    try { localStorage.setItem(KEY, JSON.stringify({ layers, base, globe, band, vband, mode, opacity })); } catch { /* private window */ }
  }
  subs.forEach((f) => f());
}
export const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useStore = <T,>(pick: (s: State) => T): T => useSyncExternalStore(subscribe, () => pick(state));

let toastId = 0;
export const closeToast = (id: number) => setState({ toasts: state.toasts.filter((t) => t.id !== id) });
export function toast(text: string, more: { title?: string; urgent?: boolean } = {}) {
  const id = ++toastId;
  setState({ toasts: [...state.toasts, { id, text, ...more }].slice(-6) });
  const start = () => setTimeout(() => closeToast(id), more.urgent ? 120000 : 12000);
  // A message in a hidden tab waits until somebody can see it.
  if (!document.hidden) return void start();
  const seen = () => { if (document.hidden) return; document.removeEventListener('visibilitychange', seen); start(); };
  document.addEventListener('visibilitychange', seen);
}

type ConfigReply = { station: Station; configured: boolean; warnings: string[] };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Take over what the server says the settings are. Parts that did not change keep their identity. */
export function applyConfig(r: ConfigReply) {
  const { settings, ...station } = r.station;
  const next = Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, same(v, state.settings[k]) ? state.settings[k] : v]));
  setState({ station: same(station, state.station) ? state.station : station, settings: next, configured: r.configured, warnings: r.warnings });
}
export const loadConfig = () => api<ConfigReply>('config').then(applyConfig);
/** The parts of b that differ from a. Radio links are compared one by one, as the server merges them. */
export const edits = (a: Record<string, any>, b: Record<string, any>): Record<string, any> =>
  Object.fromEntries(Object.entries(b).filter(([k, v]) => !same(v, a[k])).map(([k, v]) => [k, k === 'integrations' ? edits(a[k], v) : v]));
/** Save the station, or only some top-level keys of it. What is left out keeps its saved value. */
export const saveStation = async (patch: object) => applyConfig(await send('config', 'PUT', patch) as ConfigReply);
/** Current values of a settings section, complete and inside their limits. */
export const useSection = <T = Values>(id: string): T => useStore((s) => s.settings[id]) as T;
/** Save only the fields given. Throws with a message that names a bad field. */
export const saveSection = async (id: string, patch: Values) => applyConfig(await send('settings/' + id, 'PUT', patch) as ConfigReply);

export const loadNotices = () => api<NoticesReply>('notices').then((notices) => setState({ notices }), () => {});

/**
 * Fetch now and on a timer. Keeps the last good data and says so when a refresh fails. late lists the old copies
 * behind the data; an entry without a name is the time of the last good reply after a refresh that failed.
 */
export function useApi<T = any>(path: string | null, seconds = 0) {
  const [got, setGot] = useState<{ data: T; stale: StaleList; at: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let on = true;
    let poor = false;
    const run = () => read<T>(path).then((r) => { if (on) { poor = r.stale.length > 0; setGot({ ...r, at: Date.now() }); setError(null); } }, (e) => { if (on) { poor = true; setError(e.message); } });
    const again = () => { if (poor) run(); };
    run();
    onBack.add(again);
    const t = seconds ? setInterval(run, seconds * 1000) : 0;
    return () => { on = false; clearInterval(t); onBack.delete(again); };
  }, [path, seconds, n]);
  const late = useMemo((): StaleList => (!got ? [] : error ? [...got.stale, ['', got.at]] : got.stale), [got, error]);
  return { data: got?.data ?? null, error, late, reload: useCallback(() => setN((x) => x + 1), []) };
}
export function useNow(ms = 1000) {
  const [t, set] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => set(Date.now()), ms); return () => clearInterval(i); }, [ms]);
  return t;
}
/** info is the text of the spot, which may name a mode. */
export async function tuneRig(mhz: number, mode?: string, info?: string) {
  try {
    const r = await send('rig/tune', 'POST', { mhz, mode, info });
    // Digital spots are tuned to the usual dial, which can differ from the frequency of the spot.
    const { licence, extraMarginHz } = state.settings.privileges as { licence: Licence; extraMarginHz: number };
    const plan = planTune({ mhz, mode, info, licence, extraMarginHz });
    toast(['Radio set to ' + (plan.ok ? plan.hz / 1e6 : mhz).toFixed(4) + ' MHz.', r.note].filter(Boolean).join(' '));
  } catch (e: any) { toast(e.message); }
}
/** Functions to call for each new alert; see src/notify.ts. */
export const onPopup = new Set<(p: Popup) => void>();
// --- Live events ------------------------------------------------------------------------------------
type Listener = (data: any) => void;
const listeners = new Map<string, Set<Listener>>();
let stream: EventSource | null = null;
let retry = 0;
let retryMs = 5000;
let wasOpen = false;
const raise = (event: string, data?: unknown) => {
  // A listener that fails must not stop the others.
  for (const f of [...(listeners.get(event) ?? [])]) try { f(data); } catch (e) { console.error('Listener for ' + event + ' failed', e); }
};
const hear = (es: EventSource, event: string) => es.addEventListener(event, (e) => raise(event, JSON.parse((e as MessageEvent).data)));
/**
 * Call f for each event of this name that the server sends with push(). Returns a function that ends it. All
 * parts of the page share one stream, because the server and the browser both limit how many there can be.
 * 'open' comes, without data, each time the stream connects: read again what may have been missed.
 */
export function onLive(event: string, f: Listener): () => void {
  const mine: Listener = (d) => f(d);
  let set = listeners.get(event);
  if (!set) {
    listeners.set(event, set = new Set());
    if (stream && event !== 'open') hear(stream, event);
  }
  set.add(mine);
  return () => { set.delete(mine); };
}
export function disconnectLive() {
  clearTimeout(retry);
  stream?.close();
  stream = null;
}
/** Opens the stream of this page, in place of an earlier one. */
export function connectLive() {
  disconnectLive();
  const es = (stream = new EventSource('/api/live'));
  es.addEventListener('open', () => {
    answered();
    retryMs = 5000;
    // Settings may have changed while this page was not listening, also if that took a new stream.
    if (wasOpen) loadConfig().catch(() => {});
    wasOpen = true;
    raise('open');
  });
  es.addEventListener('error', () => {
    // A refused or dropped stream does not mean that the program is gone, so ask it.
    if (es === stream) api<OfflineState>('offline').then(applyNet).catch(() => {});
    // The browser retries a dropped connection by itself, but gives up for good when the server refuses one.
    if (es !== stream || es.readyState !== EventSource.CLOSED) return;
    retry = window.setTimeout(connectLive, retryMs);
    retryMs = Math.min(60000, retryMs * 2);
  });
  for (const event of listeners.keys()) if (event !== 'open') hear(es, event);
}

let soon = 0;
/** Changes often come in bursts, so the list is read once for each burst. */
const noticesSoon = () => { clearTimeout(soon); soon = window.setTimeout(loadNotices, 150); };
onLive('open', () => {
  api('equipment').then((e) => setState({ equipment: e, packets: e.mesh.packets })).catch(() => {});
  loadNotices();
  api<OfflineState>('offline').then(applyNet).catch(() => {});
});
export function applyNet(r: OfflineState) {
  const returned = state.net?.state === 'offline' && r.net.state === 'online';
  setState({ net: r.net, packs: same(r.packs, state.packs) ? state.packs : r.packs, job: r.job });
  if (returned) back();
}
onLive('offline', applyNet);
onLive('equipment', (d) => setState({ equipment: { ...state.equipment, ...d } }));
onLive('decode', (d) => setState({ decodes: [d, ...state.decodes].slice(0, 300) }));
onLive('mesh', (d) => setState({ packets: [d, ...state.packets].slice(0, 200) }));
onLive('log', (d) => { if (d.error) toast(d.error, { title: 'Contact not saved', urgent: true }); else if (d.added) toast('Contact logged. ' + d.total + ' in the log.'); });
onLive('config', () => { loadConfig().catch(() => {}); });
onLive('notice', (d) => { noticesSoon(); onPopup.forEach((f) => f(d)); });
onLive('notice-update', noticesSoon);
