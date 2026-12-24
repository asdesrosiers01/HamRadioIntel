// Local radios. All listen-only, except that rigctld may set frequency and mode when the station owner
// turns on allowTune. Nothing here can key a transmitter.
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { station } from './config.ts';
import { addAdif } from './adif.ts';
import { fromGrid } from '../shared/geo.ts';
import { bandOf } from '../shared/bands.ts';

export const live = new EventEmitter();
live.setMaxListeners(100);
type Link = { state: 'off' | 'connecting' | 'connected' | 'error'; detail?: string };
export const equipment = {
  rig: { state: 'off' } as Link & { mhz?: number; mode?: string },
  wsjtx: { state: 'off' } as Link & { mhz?: number; mode?: string; transmitting?: boolean },
  mesh: { state: 'off', packets: [], contacts: [] } as Link & { name?: string; packets: MeshPacket[]; contacts: MeshContact[] },
};
export type MeshPacket = { time: number; snr: number; rssi: number; kind: string; route: string; hops: number; bytes: number };
export type MeshContact = { key: string; name: string; type: number; lat: number; lon: number; time: number };
const push = (event: string, data: unknown) => live.emit('event', event, data);
const set = (k: 'rig' | 'wsjtx' | 'mesh', v: object) => {
  Object.assign(equipment[k], v);
  const { packets, contacts, ...rest } = equipment[k] as any;
  push('equipment', { [k]: rest });
};

let stops: (() => void)[] = [];
export function restartEquipment() {
  for (const s of stops) s();
  stops = [];
  for (const k of ['rig', 'wsjtx', 'mesh'] as const) set(k, { state: 'off', detail: undefined });
  const i = station().integrations;
  if (i.rigctld.enabled) stops.push(rigctld(i.rigctld.host, i.rigctld.port));
  if (i.wsjtx.enabled) stops.push(wsjtx(i.wsjtx.port, i.wsjtx.multicast));
  if (i.meshcore.enabled) stops.push(meshcore(i.meshcore));
}

// --- Hamlib rigctld -------------------------------------------------------------------------------
let rigSend: ((cmd: string, lines: number) => Promise<string[]>) | null = null;
function rigctld(host: string, port: number) {
  let stopped = false;
  let sock: net.Socket | null = null;
  let timer: NodeJS.Timeout;
  const connect = () => {
    set('rig', { state: 'connecting' });
    let buf = '';
    const queue: { lines: number; done: (l: string[]) => void; fail: (e: Error) => void }[] = [];
    const s = (sock = net.connect({ host, port }));
    s.setTimeout(8000, () => s.destroy(new Error('No reply from rigctld')));
    s.on('data', (d) => {
      buf += d.toString();
      while (queue.length) {
        const parts = buf.split('\n');
        const err = /^RPRT -\d+/.test(parts[0]) && parts.length > 1;
        const n = err ? 1 : queue[0].lines;
        if (parts.length <= n) break;
        buf = parts.slice(n).join('\n');
        const q = queue.shift()!;
        if (err) q.fail(new Error('Radio refused the command (' + parts[0] + ')')); else q.done(parts.slice(0, n));
      }
    });
    const send = (cmd: string, lines: number) => new Promise<string[]>((done, fail) => { queue.push({ lines, done, fail }); s.write(cmd + '\n'); });
    s.on('connect', async () => {
      rigSend = send;
      while (!stopped && !s.destroyed) {
        try {
          const [f] = await send('f', 1);
          const [mode] = await send('m', 2);
          if (Number(f) / 1e6 !== equipment.rig.mhz || mode !== equipment.rig.mode || equipment.rig.state !== 'connected') set('rig', { state: 'connected', mhz: Number(f) / 1e6, mode, detail: undefined });
        } catch (e: any) { set('rig', { state: 'error', detail: e.message }); }
        await new Promise((r) => setTimeout(r, 1000));
      }
    });
    s.on('error', (e) => set('rig', { state: 'error', detail: e.message }));
    s.on('close', () => {
      if (rigSend === send) rigSend = null;
      for (const q of queue) q.fail(new Error('Radio link closed'));
      if (!stopped) { if (equipment.rig.state === 'connected') set('rig', { state: 'error', detail: 'Disconnected' }); timer = setTimeout(connect, 10000); }
    });
  };
  connect();
  return () => { stopped = true; clearTimeout(timer); sock?.destroy(); };
}
export async function tune(mhz: number, mode?: string) {
  if (!station().integrations.rigctld.allowTune) throw new Error('Tuning from the map is turned off in Station settings');
  if (!rigSend) throw new Error('The radio is not connected');
  if (!bandOf(mhz)) throw new Error('That frequency is outside the amateur bands');
  await rigSend('F ' + Math.round(mhz * 1e6), 1);
  const m = !mode ? null : /^(CW|RTTY)$/i.test(mode) ? mode.toUpperCase() : /^(SSB|PH)$/i.test(mode) ? (mhz < 10 && !(mhz > 5 && mhz < 6) ? 'LSB' : 'USB') : /^FT|DATA|PSK|JT/i.test(mode) ? 'PKTUSB' : null;
  if (m) await rigSend('M ' + m + ' 0', 1);
}

// --- WSJT-X / JTDX UDP broadcast ------------------------------------------------------------------
export function parseWsjtx(b: Buffer): any {
  if (b.length < 12 || b.readUInt32BE(0) !== 0xadbccbda) return null;
  let o = 8;
  const u32 = () => { const v = b.readUInt32BE(o); o += 4; return v; };
  const str = () => { const n = u32(); if (n === 0xffffffff) return ''; const s = b.toString('utf8', o, o + n); o += n; return s; };
  const bool = () => b.readUInt8(o++) !== 0;
  const type = u32();
  str();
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
function wsjtx(port: number, multicast?: string) {
  const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  s.on('error', (e) => { set('wsjtx', { state: 'error', detail: e.message }); });
  s.on('message', (raw) => {
    let m: any;
    try { m = parseWsjtx(raw); } catch { return; }
    if (!m) return;
    if (m.type === 'status') set('wsjtx', { state: 'connected', mhz: m.mhz, mode: m.mode, transmitting: m.transmitting });
    if (m.type === 'decode' && m.isNew) {
      const w = m.message.split(' ');
      const grid = /^[A-R]{2}\d{2}$/.test(w.at(-1)) && w.at(-1) !== 'RR73' ? w.at(-1) : null;
      const at = fromGrid(grid);
      push('decode', { time: Date.now(), snr: m.snr, message: m.message, mhz: equipment.wsjtx.mhz ?? null, call: at ? w.at(-2) : null, grid, lat: at?.lat ?? null, lon: at?.lon ?? null });
    }
    if (m.type === 'adif') addAdif(m.adif).then((r) => push('log', r)).catch(() => {});
  });
  s.bind(port, multicast ? undefined : '127.0.0.1', () => {
    try { if (multicast) s.addMembership(multicast); set('wsjtx', { state: 'connecting', detail: 'Listening on UDP ' + port }); } catch (e: any) { set('wsjtx', { state: 'error', detail: e.message }); }
  });
  return () => { try { s.close(); } catch { /* already closed */ } };
}

// --- MeshCore companion radio (USB serial or Wi-Fi) -----------------------------------------------
export class MeshFrames {
  buf = Buffer.alloc(0);
  add(d: Uint8Array): Buffer[] {
    this.buf = Buffer.concat([this.buf, d]);
    const out: Buffer[] = [];
    while (this.buf.length >= 3) {
      const n = this.buf.readUInt16LE(1);
      if (this.buf[0] !== 0x3e || n === 0 || n > 1024) { this.buf = this.buf.subarray(1); continue; }
      if (this.buf.length < 3 + n) break;
      out.push(Buffer.from(this.buf.subarray(3, 3 + n)));
      this.buf = this.buf.subarray(3 + n);
    }
    return out;
  }
}
export const meshFrame = (data: number[]) => Buffer.from([0x3c, data.length & 255, data.length >> 8, ...data]);
const KINDS = ['Request', 'Response', 'Direct message', 'Ack', 'Advert', 'Channel message', 'Channel data', 'Anonymous request', 'Path', 'Trace', 'Multipart', 'Control'];
const ROUTES = ['Flood (scoped)', 'Flood', 'Direct', 'Direct (scoped)'];
export function parseMesh(f: Buffer, now = Date.now()): { packet?: MeshPacket; contact?: MeshContact; self?: string } | null {
  if (f[0] === 0x88 && f.length >= 5) {
    const h = f[3];
    const route = h & 3;
    // Scoped routes carry four bytes of transport codes before the path length.
    const path = f[4 + (route === 0 || route === 3 ? 4 : 0)] ?? 0;
    return { packet: { time: now, snr: f.readInt8(1) / 4, rssi: f.readInt8(2), kind: KINDS[(h >> 2) & 15] ?? 'Other', route: ROUTES[route], hops: path & 63, bytes: f.length - 3 } };
  }
  if ((f[0] === 3 || f[0] === 0x8a) && f.length >= 144) {
    return { contact: { key: f.toString('hex', 1, 7), type: f[33], name: f.toString('utf8', 100, 132).split('\0')[0], time: f.readUInt32LE(132) * 1000, lat: f.readInt32LE(136) / 1e6, lon: f.readInt32LE(140) / 1e6 } };
  }
  if (f[0] === 5 && f.length > 58) return { self: f.toString('utf8', 58).split('\0')[0] };
  return null;
}
function meshcore(c: { transport: string; path?: string; host?: string; port?: number }) {
  let stopped = false;
  let timer: NodeJS.Timeout;
  let close = () => {};
  const retry = (detail: string) => {
    if (stopped) return;
    set('mesh', { state: 'error', detail });
    clearTimeout(timer);
    timer = setTimeout(open, 15000);
  };
  const run = (stream: { write: (b: Buffer) => unknown; on: (e: string, f: (x: any) => void) => unknown }) => {
    const frames = new MeshFrames();
    set('mesh', { state: 'connected', detail: undefined });
    stream.on('data', (d) => {
      for (const f of frames.add(d)) {
        const m = parseMesh(f);
        if (m?.self) { set('mesh', { name: m.self }); stream.write(meshFrame([4])); }
        if (m?.packet) { equipment.mesh.packets = [m.packet, ...equipment.mesh.packets].slice(0, 200); push('mesh', m.packet); }
        if (m?.contact) equipment.mesh.contacts = [m.contact, ...equipment.mesh.contacts.filter((x) => x.key !== m.contact!.key)].slice(0, 1000);
      }
    });
    // App start: identifies this client; the radio answers with its own details.
    stream.write(meshFrame([1, 3, 0, 0, 0, 0, 0, 0, ...Buffer.from('HamRadioIntel')]));
  };
  const open = async () => {
    set('mesh', { state: 'connecting' });
    try {
      if (c.transport === 'tcp') {
        const s = net.connect({ host: c.host ?? '127.0.0.1', port: c.port ?? 5000 }, () => run(s));
        close = () => s.destroy();
        s.on('error', (e) => retry(e.message));
        s.on('close', () => retry('Disconnected'));
      } else {
        if (!c.path) return retry('No serial port chosen');
        const { SerialPort } = await import('serialport');
        const s = new SerialPort({ path: c.path, baudRate: 115200 }, (e) => (e ? retry(e.message) : run(s)));
        close = () => { if (s.isOpen) s.close(); };
        s.on('close', () => retry('Disconnected'));
      }
    } catch (e: any) { retry(e.message); }
  };
  open();
  return () => { stopped = true; clearTimeout(timer); close(); };
}
