// WSJT-X and JTDX UDP broadcasts. Listen only: this socket never sends, because replies can start a
// transmission.
import dgram from 'node:dgram';
import { networkInterfaces } from 'node:os';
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

/** Is this an address of this computer? A multicast datagram carries the address of a network card, not 127.0.0.1. */
export const ownAddress = (a: string): boolean => a.startsWith('127.') || Object.values(networkInterfaces()).some((list) => list?.some((i) => i.address === a));

const QUIET_MS = 60000;
/** A multicast socket hears the whole network, so other computers are ignored unless otherComputers is true. */
export function wsjtx(port: number, multicast?: string, otherComputers = false) {
  let stopped = false;
  let sock: dgram.Socket | null = null;
  let timer: NodeJS.Timeout;
  let heard = 0;
  // A lost contact stays on show until the link restarts, whatever else happens.
  let unsaved = 0;
  let lost = '';
  const detail = (now = '') => [now, lost].filter(Boolean).join('. ') || undefined;
  const failedToSave = (e: any) => {
    const at = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    lost = (++unsaved === 1 ? 'A contact was not saved at ' : unsaved + ' contacts were not saved, the last at ') + at + ': ' + (e?.message ?? e) + '. To add it later, import the log file of WSJT-X under Setup.';
    console.error('WSJT-X: ' + lost);
    if (stopped) return;
    set('wsjtx', { detail: detail() });
    push('log', { error: lost });
  };
  const open = () => {
    const s = (sock = dgram.createSocket({ type: 'udp4', reuseAddr: true }));
    const failed = (why: string) => {
      if (stopped || sock !== s) return;
      sock = null;
      try { s.close(); } catch { /* already closed */ }
      set('wsjtx', { state: 'error', detail: detail(why) });
      clearTimeout(timer);
      timer = setTimeout(open, 10000);
    };
    s.on('error', (e) => failed(e.message));
    s.on('message', (raw, from) => {
      let m: any;
      try { m = parseWsjtx(raw); } catch { return; }
      if (!m) return;
      if (!otherComputers && !ownAddress(from.address)) {
        if (equipment.wsjtx.state === 'listening') set('wsjtx', { detail: detail('WSJT-X on another computer is ignored. You can allow it under Setup') });
        return;
      }
      heard = Date.now();
      if (m.type === 'status') set('wsjtx', { state: 'connected', detail: detail(), mhz: m.mhz, mode: m.mode, transmitting: m.transmitting });
      else if (equipment.wsjtx.state !== 'connected') set('wsjtx', { state: 'connected', detail: detail() });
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
      if (m.type === 'adif') addAdif(m.adif, 'wsjtx', false).then((r) => push('log', r), failedToSave);
    });
    s.bind(port, multicast ? undefined : '127.0.0.1', () => {
      try { if (multicast) s.addMembership(multicast); set('wsjtx', { state: 'listening', detail: detail('Listening on UDP ' + port) }); } catch (e: any) { failed(e.message); }
    });
  };
  const watch = setInterval(() => {
    const ms = Date.now() - heard;
    // WSJT-X that closed while transmitting must not look as if it still is.
    if (heard && sock && ms >= QUIET_MS) set('wsjtx', { state: 'quiet', detail: detail('Nothing heard for ' + Math.floor(ms / 60000) + ' min'), transmitting: false });
  }, 5000);
  open();
  return () => { stopped = true; clearTimeout(timer); clearInterval(watch); try { sock?.close(); } catch { /* already closed */ } };
}
