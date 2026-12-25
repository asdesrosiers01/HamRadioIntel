// WSJT-X and JTDX UDP broadcasts. Listen only: this socket never sends, because replies can start a
// transmission.
import dgram from 'node:dgram';
import { fromGrid } from '../../shared/geo.ts';
import { addAdif } from '../adif.ts';
import { bus } from '../core/exchange.ts';
import { push } from '../core/live.ts';
import { equipment, set } from './state.ts';

export function parseWsjtx(b: Buffer): any {
  if (b.length < 12 || b.readUInt32BE(0) !== 0xadbccbda) return null;
  let o = 8;
  const u32 = () => { const v = b.readUInt32BE(o); o += 4; return v; };
  const str = () => { const n = u32(); if (n === 0xffffffff) return ''; const s = b.toString('utf8', o, o + n); o += n; return s; };
  const bool = () => b.readUInt8(o++) !== 0;
  const type = u32();
  str();
  if (type === 0) return { type: 'heartbeat' };
  if (type === 1) {
    const hz = Number(b.readBigUInt64BE(o));
    o += 8;
    const mode = str(); str(); str(); str(); bool();
    return { type: 'status', mhz: hz / 1e6, mode, transmitting: bool() };
  }
  if (type === 2) {
    const isNew = bool();
    u32();
    const snr = b.readInt32BE(o);
    o += 12;
    const df = u32();
    const mode = str();
    return { type: 'decode', isNew, snr, df, mode, message: str() };
  }
  if (type === 12) return { type: 'adif', adif: str() };
  return null;
}

export type Decode = { time: number; snr: number; message: string; mhz: number | null; call: string | null; grid: string | null; lat: number | null; lon: number | null };
const recent: Decode[] = [];
/** Decodes from the last 15 minutes, newest first, at most 300. */
export const recentDecodes = (): Decode[] => recent.filter((d) => Date.now() - d.time < 15 * 60000);

const QUIET_MS = 60000;
export function wsjtx(port: number, multicast?: string) {
  let stopped = false;
  let sock: dgram.Socket | null = null;
  let timer: NodeJS.Timeout;
  let heard = 0;
  const open = () => {
    const s = (sock = dgram.createSocket({ type: 'udp4', reuseAddr: true }));
    const failed = (detail: string) => {
      if (stopped || sock !== s) return;
      sock = null;
      try { s.close(); } catch { /* already closed */ }
      set('wsjtx', { state: 'error', detail });
      clearTimeout(timer);
      timer = setTimeout(open, 10000);
    };
    s.on('error', (e) => failed(e.message));
    s.on('message', (raw) => {
      let m: any;
      try { m = parseWsjtx(raw); } catch { return; }
      if (!m) return;
      heard = Date.now();
      if (m.type === 'status') set('wsjtx', { state: 'connected', detail: undefined, mhz: m.mhz, mode: m.mode, transmitting: m.transmitting });
      else if (equipment.wsjtx.state !== 'connected') set('wsjtx', { state: 'connected', detail: undefined });
      if (m.type === 'decode' && m.isNew) {
        const w = m.message.split(' ');
        const grid = /^[A-R]{2}\d{2}$/.test(w.at(-1)) && w.at(-1) !== 'RR73' ? w.at(-1) : null;
        const at = fromGrid(grid);
        const d: Decode = { time: Date.now(), snr: m.snr, message: m.message, mhz: equipment.wsjtx.mhz ?? null, call: at ? w.at(-2) : null, grid, lat: at?.lat ?? null, lon: at?.lon ?? null };
        recent.unshift(d);
        recent.length = Math.min(recent.length, 300);
        push('decode', d);
        bus.emit('decode', d);
      }
      if (m.type === 'adif') addAdif(m.adif, 'wsjtx').then((r) => push('log', r)).catch((e) => set('wsjtx', { detail: 'A contact was not saved: ' + e.message }));
    });
    s.bind(port, multicast ? undefined : '127.0.0.1', () => {
      try { if (multicast) s.addMembership(multicast); set('wsjtx', { state: 'listening', detail: 'Listening on UDP ' + port }); } catch (e: any) { failed(e.message); }
    });
  };
  const watch = setInterval(() => {
    const ms = Date.now() - heard;
    // WSJT-X that closed while transmitting must not look as if it still is.
    if (heard && sock && ms >= QUIET_MS) set('wsjtx', { state: 'quiet', detail: 'Nothing heard for ' + Math.floor(ms / 60000) + ' min', transmitting: false });
  }, 5000);
  open();
  return () => { stopped = true; clearTimeout(timer); clearInterval(watch); try { sock?.close(); } catch { /* already closed */ } };
}
