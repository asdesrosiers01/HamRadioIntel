// Starts the real server against simulated radios and a simulated Internet.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import dgram from 'node:dgram';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Waits up to 15 seconds for f to be true. An error counts as not yet. */
export async function until(what: string, f: () => unknown, ms = 15000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await (async () => f())().catch(() => false)) return;
  assert.fail('Timed out: ' + what);
}
/** Start a TCP server on a free loopback port. */
export const listen = (s: net.Server, port = 0) => new Promise<number>((r, fail) => { s.once('error', fail); s.listen(port, '127.0.0.1', () => r((s.address() as AddressInfo).port)); });
export async function freeTcp(): Promise<number> {
  const s = net.createServer();
  const port = await listen(s);
  await new Promise((r) => s.close(r));
  return port;
}
export const freeUdp = () => new Promise<number>((r) => { const s = dgram.createSocket('udp4'); s.bind(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

/** An invented station. Its exact digits must never appear in a request to another service. */
export const STATION = {
  callsign: 'N0CALL', lat: 41.2345, lon: -97.8765, place: 'Testville',
  radios: [{ id: 'hf', name: 'Test HF', bands: '160m-6m', powerW: 100 }],
  antennas: [{ id: 'wire', name: 'Test wire', type: 'wire', use: 'hf', heightM: 10, gainDbi: 2, lossDb: 1 }],
  notify: { satellites: [], minElevation: 15, leadMinutes: 10 },
};
export type Fixture = { match: string; status?: number; type?: string; headers?: Record<string, string>; body?: unknown; bodyBase64?: string; down?: boolean; delayMs?: number };
export type StartOptions = {
  /** Values by settings section, such as { alerts: { on: false } }. */
  settings?: Record<string, Record<string, unknown>>;
  integrations?: Record<string, unknown>;
  /** Replaces parts of the test station. */
  station?: Record<string, unknown>;
  /** The settings file exactly as given, instead of the three above. null for none. */
  config?: string | null;
  fixtures?: Fixture[];
  env?: Record<string, string>;
  /** Use the folder of an earlier server, with its data. Its settings file is left alone unless config or settings are given. */
  dir?: string;
};
export type Reply = { status: number; headers: http.IncomingHttpHeaders; body: string; json: any };
export type LiveEvent = { event: string; data: any };

const STARTED = /HamRadioIntel: https?:\/\/\S+:(\d+)/;
const running = new Set<ChildProcess>();
process.on('exit', () => { for (const c of running) c.kill(); });

export async function startServer(o: StartOptions = {}) {
  const dir = o.dir ?? await mkdtemp(path.join(os.tmpdir(), 'hri-'));
  const file = (n: string) => path.join(dir, n);
  if (o.config !== undefined) { if (o.config !== null) await writeFile(file('station.json'), o.config); }
  else if (!o.dir || o.settings || o.integrations || o.station) await writeFile(file('station.json'), JSON.stringify({ ...STATION, integrations: o.integrations ?? {}, ...o.station, settings: o.settings ?? {} }));
  const setFixtures = (list: Fixture[]) => writeFile(file('fixtures.json'), JSON.stringify(list));
  await setFixtures(o.fixtures ?? []);
  let output = '';
  const child = spawn(process.execPath, ['--import', './test/fake-net.ts', 'server/index.ts'], {
    env: { ...process.env, HRI_PORT: '0', HRI_HOST: '127.0.0.1', HRI_ALLOWED_HOSTS: '', HRI_CONFIG: file('station.json'), HRI_DATA_DIR: file('data'), HRI_DIST: file('no-dist'), HRI_TEST_FIXTURES: file('fixtures.json'), HRI_TEST_REQUESTS: file('requests.txt'), ...o.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(child);
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  let exit: number | null = null;
  const ended = new Promise<number | null>((r) => child.once('exit', (c) => { exit = c; running.delete(child); r(c); }));
  await Promise.race([until('server start', () => STARTED.test(output)), ended.then(() => { throw new Error('The server ended (' + exit + '): ' + output); })]);
  const port = Number(STARTED.exec(output)![1]);

  /** Any request, with full control of the headers. A path without a leading / is under /api/. */
  const raw = (method: string, p: string, headers: Record<string, string> = {}, body = '') => new Promise<Reply>((done, fail) => {
    const q = http.request({ host: '127.0.0.1', port, path: p.startsWith('/') ? p : '/api/' + p, method, headers, agent: false }, (r) => {
      let text = '';
      r.on('data', (d) => { text += d; });
      r.on('end', () => { let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ } done({ status: r.statusCode!, headers: r.headers, body: text, json }); });
      r.on('error', fail);
    });
    q.on('error', fail);
    q.end(body);
  });
  const lives = new Set<() => void>();
  const api = {
    port, dir, raw, setFixtures, ended,
    url: (p: string) => 'http://127.0.0.1:' + port + '/api/' + p,
    /** Everything the server printed. */
    output: () => output,
    /** Resolves the data, or throws with the message of the server. */
    get: async <T = any>(p: string): Promise<T> => { const r = await raw('GET', p); if (r.status !== 200) throw new Error(r.status + ' ' + (r.json?.error ?? r.body)); return r.json; },
    /** A write as the page sends it. */
    send: (p: string, method: 'PUT' | 'POST', body: unknown = {}) => raw(method, p, { 'Content-Type': 'application/json', 'X-HRI': '1' }, JSON.stringify(body)),
    /** Open a page's live stream. While one is open the alert rules run. */
    live: async (headers: Record<string, string> = {}) => {
      const events: LiveEvent[] = [];
      let open = true;
      let q!: http.ClientRequest;
      const status = await new Promise<number>((done, fail) => {
        q = http.request({ host: '127.0.0.1', port, path: '/api/live', headers, agent: false }, (r) => {
          let buf = '';
          r.on('data', (d) => {
            buf += d;
            for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
              const m = /^event: (.*)\ndata: (.*)$/s.exec(buf.slice(0, i));
              buf = buf.slice(i + 2);
              if (m) events.push({ event: m[1], data: JSON.parse(m[2]) });
            }
          });
          r.on('close', () => { open = false; });
          r.on('error', () => {});
          done(r.statusCode!);
        });
        q.on('error', (e) => { open = false; fail(e); });
        q.end();
      });
      const close = () => { q.destroy(); lives.delete(close); };
      lives.add(close);
      return { status, events, close, isOpen: () => open, named: (event: string) => events.filter((e) => e.event === event).map((e) => e.data) };
    },
    /** Every address the server asked for so far, and blocked connections as "BLOCKED host:port". */
    requests: async () => (await readFile(file('requests.txt'), 'utf8').catch(() => '')).split('\n').filter(Boolean),
    /** Ends the server. The folder is deleted unless keep is true. */
    stop: async (keep = false) => {
      for (const c of lives) c();
      child.kill();
      await ended;
      if (!keep) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    },
  };
  return api;
}
export type TestServer = Awaited<ReturnType<typeof startServer>>;

/** Fails if any request holds more of the location than 0.1 degree. */
export async function assertPrivate(s: TestServer) {
  for (const u of await s.requests()) assert.ok(!/41\.23|97\.87|97\.88|41\.24/.test(decodeURIComponent(u)), 'Exact location sent: ' + u);
}

/** A radio behind rigctld. log holds every command except the two it is polled with. */
export async function fakeRig() {
  const log: string[] = [];
  let hz = 14074000;
  const s = net.createServer((c) => {
    c.on('error', () => {});
    c.on('data', (d) => {
      for (const line of d.toString().trim().split('\n')) {
        if (line === 'f') c.write(hz + '\n');
        else if (line === 'm') c.write('USB\n2400\n');
        else { log.push(line); if (line.startsWith('F ')) hz = Number(line.slice(2)); c.write('RPRT 0\n'); }
      }
    });
  });
  return { port: await listen(s), log, close: () => s.close() };
}
/** A MeshCore companion radio over TCP. connections counts how often it was opened. */
export async function fakeMesh() {
  const seen = { connections: 0 };
  const s = net.createServer((c) => {
    seen.connections++;
    c.on('error', () => {});
    const frame = (b: Buffer) => c.write(Buffer.concat([Buffer.from([0x3e, b.length & 255, b.length >> 8]), b]));
    c.on('data', (d) => {
      // App start (1) gets the radio's own details; contact request (4) gets one contact.
      if (d[3] === 1) { const b = Buffer.alloc(70); b[0] = 5; b.write('SimNode', 58, 'utf8'); frame(b); frame(Buffer.from([0x88, 0x14, 0xb0, 0x15, 0x01, 0x99])); }
      if (d[3] === 4) { const b = Buffer.alloc(148); b[0] = 3; b[1] = 0xab; b[33] = 2; b.write('SimRepeater', 100); b.writeInt32LE(40000000, 136); b.writeInt32LE(-90000000, 140); frame(b); }
    });
  });
  return { port: await listen(s), seen, close: () => s.close() };
}
/** Builds WSJT-X datagrams: wsjtxPacket(type, ...parts). */
export const u32 = (v: number) => { const n = Buffer.alloc(4); n.writeInt32BE(v); return n; };
export const wsjtxText = (x: string) => Buffer.concat([u32(Buffer.byteLength(x)), Buffer.from(x)]);
export const wsjtxPacket = (type: number, ...parts: Buffer[]) => Buffer.concat([Buffer.from('adbccbda', 'hex'), u32(2), u32(type), wsjtxText('WSJT-X'), ...parts]);
export const sendUdp = async (port: number, b: Buffer) => { const c = dgram.createSocket('udp4'); await new Promise((r) => c.send(b, port, '127.0.0.1', r)); c.close(); };
