// A MeshCore companion radio by USB serial or Wi-Fi. Asks it for its details and contacts, then listens.
import net from 'node:net';
import { push } from '../core/live.ts';
import { equipment, set, type MeshContact, type MeshPacket } from './state.ts';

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
export function meshcore(c: { transport: string; path?: string; host?: string; port?: number }) {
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
    if (stopped) return close();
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
        // The radio can be silent for hours. Without keepalive, one that vanished would stay "connected".
        const s = net.connect({ host: c.host ?? '127.0.0.1', port: c.port ?? 5000 }, () => { s.setTimeout(0); s.setKeepAlive(true, 30000); run(s); });
        close = () => s.destroy();
        s.setTimeout(10000, () => s.destroy(new Error('No answer from the radio')));
        s.on('error', (e) => retry(e.message));
        s.on('close', () => retry('Disconnected'));
      } else {
        if (!c.path) return retry('No serial port chosen');
        const { SerialPort } = await import('serialport');
        if (stopped) return;
        const s = new SerialPort({ path: c.path, baudRate: 115200 }, (e) => (e ? retry(e.message) : run(s)));
        close = () => { if (s.isOpen) s.close(); };
        // Without a listener, an error on an open port (a pulled cable) would stop the whole program.
        s.on('error', (e) => { if (s.isOpen) s.close(() => {}); retry(e.message); });
        s.on('close', () => retry('Disconnected'));
      }
    } catch (e: any) { retry(e.message); }
  };
  open();
  return () => { stopped = true; clearTimeout(timer); close(); };
}
