import { useEffect, useSyncExternalStore, useState, useCallback } from 'react';
import type { Station } from '../shared/types.ts';
import type { Mode } from '../shared/bands.ts';

export async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch('/api/' + path, init);
  const body = await r.json().catch(() => ({ error: 'HTTP ' + r.status }));
  if (!r.ok) throw new Error(body.error ?? 'HTTP ' + r.status);
  return body as T;
}
export const send = (path: string, method: 'PUT' | 'POST', body: unknown) =>
  api(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export type LayerStatus = { state: 'loading' | 'ok' | 'empty' | 'error'; note?: string };
export type Decode = { time: number; snr: number; message: string; mhz: number | null; call: string | null; lat: number | null; lon: number | null };
export type State = {
  station: Station | null;
  configured: boolean;
  layers: Record<string, boolean>;
  status: Record<string, LayerStatus>;
  opacity: Record<string, number>;
  base: 'dark' | 'earth' | 'streets';
  globe: boolean;
  wall: boolean;
  band: string;
  vband: string;
  mode: Mode;
  equipment: any;
  decodes: Decode[];
  packets: any[];
  toasts: { id: number; text: string }[];
};
const KEY = 'hri-view';
const DEFAULTS = { night: true, sunmoon: true, station: true, pota: true, dx: true, iss: true, borders: true };
let saved: any = {};
try { saved = JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { /* first visit */ }

let state: State = {
  station: null, configured: true, layers: saved.layers ?? DEFAULTS, status: {}, opacity: saved.opacity ?? {},
  base: saved.base ?? 'dark', globe: saved.globe ?? false, wall: false, band: saved.band ?? '20m', vband: saved.vband ?? '2m', mode: saved.mode ?? 'FT8',
  equipment: {}, decodes: [], packets: [], toasts: [],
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
export function toast(text: string) {
  const id = ++toastId;
  setState({ toasts: [...state.toasts, { id, text }] });
  setTimeout(() => setState({ toasts: state.toasts.filter((t) => t.id !== id) }), 12000);
}

/** Fetch now and on a timer. Keeps the last good data and says so when a refresh fails. */
export function useApi<T = any>(path: string | null, seconds = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let on = true;
    const run = () => api<T>(path).then((d) => { if (on) { setData(d); setError(null); } }, (e) => { if (on) setError(e.message); });
    run();
    const t = seconds ? setInterval(run, seconds * 1000) : 0;
    return () => { on = false; clearInterval(t); };
  }, [path, seconds, n]);
  return { data, error, reload: useCallback(() => setN((x) => x + 1), []) };
}
export function useNow(ms = 1000) {
  const [t, set] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => set(Date.now()), ms); return () => clearInterval(i); }, [ms]);
  return t;
}
export async function tuneRig(mhz: number, mode?: string) {
  try { await send('rig/tune', 'POST', { mhz, mode }); toast('Radio set to ' + mhz.toFixed(4) + ' MHz'); } catch (e: any) { toast(e.message); }
}
export function connectLive() {
  const es = new EventSource('/api/live');
  const on = (name: string, f: (d: any) => void) => es.addEventListener(name, (e) => f(JSON.parse((e as MessageEvent).data)));
  const refresh = () => api('equipment').then((e) => setState({ equipment: e, packets: e.mesh.packets })).catch(() => {});
  es.addEventListener('open', refresh);
  on('equipment', (d) => setState({ equipment: { ...state.equipment, ...d } }));
  on('decode', (d) => setState({ decodes: [d, ...state.decodes].slice(0, 300) }));
  on('mesh', (d) => setState({ packets: [d, ...state.packets].slice(0, 200) }));
  on('log', (d) => { if (d.added) toast('Contact logged. ' + d.total + ' in the log.'); });
}
