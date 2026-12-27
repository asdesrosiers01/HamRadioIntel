// WSJT-X and JTDX UDP broadcasts. Listen only: this socket never sends, because replies can start a
// transmission.
import dgram from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { fromGrid } from '../../shared/geo.ts';
import { bus } from '../core/exchange.ts';
import { push } from '../core/live.ts';
import { bandName, cleanCall, cleanGrid, cleanMode, fromAdif, receiver } from './receive.ts';
import { equipment, set } from './state.ts';

/** Julian day of 1 January 1970. */
const EPOCH_DAY = 2440588;

/** null for a message that is not from WSJT-X or is of no use here. Throws if it is cut short or makes no sense. */
export function parseWsjtx(b: Buffer): any {
  if (b.length < 12 || b.readUInt32BE(0) !== 0xadbccbda) return null;
  let o = 8;
  const u32 = () => { const v = b.readUInt32BE(o); o += 4; return v; };
  const str = () => { const n = u32(); if (n === 0xffffffff) return ''; if (o + n > b.length) throw new Error('Cut short'); const s = b.toString('utf8', o, o + n); o += n; return s; };
  const bool = () => b.readUInt8(o++) !== 0;
  const u64 = () => { const v = Number(b.readBigUInt64BE(o)); o += 8; return v; };
  /** Milliseconds since 1970, or null if it is not a time that can be relied on. */
  const time = (): number | null => {
    const day = Number(b.readBigInt64BE(o)) - EPOCH_DAY;
    o += 8;
    const ms = u32();
    const kind = b.readUInt8(o++);
    let offset = 0;
    if (kind === 2) { offset = b.readInt32BE(o); o += 4; }
    if (kind > 2 || day < -20000 || day > 80000 || ms >= 86400000 || Math.abs(offset) > 86400) return null;
    const t = day * 86400000 + ms;
    if (kind) return t - offset * 1000;
    const d = new Date(t);
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, ms).getTime();
  };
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
  // Contact logged. JTDX ends after the own grid, and WSJT-X adds more; neither is needed.
  if (type === 5) {
    time();
    const call = str();
    const grid = str();
    const mhz = u64() / 1e6;
    const mode = str();
    str(); str(); str(); str(); str();
    const on = time();
    if (on === null) throw new Error('No usable time');
    return { type: 'logged', call, grid, mhz, mode, time: on };
  }
  if (type === 12) return { type: 'adif', adif: str() };
  return null;
}

export type Decode = { time: number; snr: number; message: string; mhz: number | null; /** As WSJT-X named it when this was decoded. */ mode?: string; call: string | null; grid: string | null; lat: number | null; lon: number | null };
const recent: Decode[] = [];
/** Decodes from the last 15 minutes, newest first, at most 300. */
export const recentDecodes = (): Decode[] => recent.filter((d) => Date.now() - d.time < 15 * 60000);

/** Is this an address of this computer? A multicast datagram carries the address of a network card, not 127.0.0.1. */
export const ownAddress = (a: string): boolean => a.startsWith('127.') || Object.values(networkInterfaces()).some((list) => list?.some((i) => i.address === a));

const QUIET_MS = 60000;
/** A program sends the contact it just logged, so one message with more than this is not that. */
const MAX_RECORDS = 100;
/** A multicast socket hears the whole network, so other computers are ignored unless otherComputers is true. */
export function wsjtx(port: number, multicast?: string, otherComputers = false) {
  let stopped = false;
  let sock: dgram.Socket | null = null;
  let timer: NodeJS.Timeout;
  let heard = 0;
  // A lost contact stays on show until it is saved after all or the link restarts, whatever else happens.
  const contacts = receiver('WSJT-X', 'wsjtx', () => { if (!stopped) set('wsjtx', { detail: detail() }); });
  const detail = (now = '') => [now, contacts.error()].filter(Boolean).join('. ') || undefined;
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
      try { m = parseWsjtx(raw); } catch { contacts.ignore(); return; }
      if (!m) return;
      if (!otherComputers && !ownAddress(from.address)) {
        if (equipment.wsjtx.state === 'listening') set('wsjtx', { detail: detail('WSJT-X on another computer is ignored. You can allow it under Setup') });
        return;
      }
      heard = Date.now();
      if (m.type === 'status') set('wsjtx', { state: 'connected', detail: detail(), mhz: m.mhz, mode: m.mode, transmitting: m.transmitting });
      else if (equipment.wsjtx.state !== 'connected') set('wsjtx', { state: 'connected', detail: detail() });
      if (m.type === 'decode' && m.isNew) {
        const w = m.message.trim().split(/\s+/);
        const grid = /^[A-R]{2}\d{2}$/.test(w.at(-1)) && w.at(-1) !== 'RR73' ? w.at(-1) : null;
        const at = fromGrid(grid);
        const d: Decode = { time: Date.now(), snr: m.snr, message: m.message.trim(), mhz: equipment.wsjtx.mhz ?? null, mode: equipment.wsjtx.mode, call: at ? w.at(-2) ?? null : null, grid, lat: at?.lat ?? null, lon: at?.lon ?? null };
        recent.unshift(d);
        recent.length = Math.min(recent.length, 300);
        push('decode', d);
        bus.emit('decode', d);
      }
      // Both forms of a logged contact become one record, because the log merges them.
      if (m.type === 'logged') {
        const call = cleanCall(m.call);
        if (call) contacts.saveSoon([{ call, time: m.time, band: bandName(m.mhz), mode: cleanMode(m.mode), ...(m.mhz > 0 ? { mhz: m.mhz } : {}), grid: cleanGrid(m.grid) }]);
        else contacts.ignore();
      }
      if (m.type === 'adif') try {
        const { list, refused } = fromAdif(m.adif);
        contacts.ignore(refused);
        contacts.saveSoon(list.slice(0, MAX_RECORDS));
        if (list.length > MAX_RECORDS) contacts.report(list.length - MAX_RECORDS + ' contacts in one message were not saved. To add many contacts, import the log file under Setup.');
      } catch { contacts.ignore(); }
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
  return () => { stopped = true; contacts.end(); clearTimeout(timer); clearInterval(watch); try { sock?.close(); } catch { /* already closed */ } };
}
