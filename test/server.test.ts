// Runs the real server against simulated radios. No internet needed.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import dgram from 'node:dgram';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

let dir = '';
let child: ChildProcess;
let port = 0;
let udp = 0;
const rigLog: string[] = [];
const rig = net.createServer((s) => {
  let hz = 14074000;
  s.on('error', () => {});
  s.on('data', (d) => {
    for (const c of d.toString().trim().split('\n')) {
      if (c === 'f') s.write(hz + '\n');
      else if (c === 'm') s.write('USB\n2400\n');
      else { rigLog.push(c); if (c.startsWith('F ')) hz = Number(c.slice(2)); s.write('RPRT 0\n'); }
    }
  });
});
const mesh = net.createServer((s) => {
  s.on('error', () => {});
  const frame = (b: Buffer) => s.write(Buffer.concat([Buffer.from([0x3e, b.length & 255, b.length >> 8]), b]));
  s.on('data', (d) => {
    // App start (1) gets the radio's own details; contact request (4) gets one contact.
    if (d[3] === 1) { const b = Buffer.alloc(70); b[0] = 5; b.write('SimNode', 58, 'utf8'); frame(b); frame(Buffer.from([0x88, 0x14, 0xb0, 0x15, 0x01, 0x99])); }
    if (d[3] === 4) { const b = Buffer.alloc(148); b[0] = 3; b[1] = 0xab; b[33] = 2; b.write('SimRepeater', 100); b.writeInt32LE(40000000, 136); b.writeInt32LE(-90000000, 140); frame(b); }
  });
});
const listen = (s: net.Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
const freeUdp = () => new Promise<number>((r) => { const s = dgram.createSocket('udp4'); s.bind(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const url = (p: string) => 'http://127.0.0.1:' + port + '/api/' + p;
const get = async (p: string) => (await fetch(url(p))).json() as any;
const until = async (what: string, f: () => Promise<boolean>) => { for (let i = 0; i < 60; i++) { if (await f().catch(() => false)) return; await new Promise((r) => setTimeout(r, 150)); } assert.fail('Timed out: ' + what); };
const raw = (method: string, p: string, headers: Record<string, string>, body = '') => new Promise<number>((done, fail) => {
  const q = http.request({ host: '127.0.0.1', port, path: '/api/' + p, method, headers }, (r) => { r.resume(); done(r.statusCode!); });
  q.on('error', fail);
  q.end(body);
});

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'hri-'));
  const [rp, mp] = [await listen(rig), await listen(mesh)];
  const spare = net.createServer();
  port = await listen(spare);
  await new Promise((r) => spare.close(r));
  udp = await freeUdp();
  const cfg = JSON.parse(await readFile('config/station.example.json', 'utf8'));
  cfg.callsign = 'K1ABC';
  cfg.integrations = { rigctld: { enabled: true, host: '127.0.0.1', port: rp, allowTune: true }, wsjtx: { enabled: true, port: udp }, meshcore: { enabled: true, transport: 'tcp', host: '127.0.0.1', port: mp } };
  await writeFile(path.join(dir, 'station.json'), JSON.stringify(cfg));
  child = spawn(process.execPath, ['server/index.ts'], { env: { ...process.env, HRI_PORT: String(port), HRI_CONFIG: path.join(dir, 'station.json'), HRI_DATA_DIR: dir }, stdio: 'ignore' });
  await until('server start', async () => (await get('config')).configured);
});
after(async () => { child.kill(); rig.close(); mesh.close(); await new Promise((r) => setTimeout(r, 300)); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

test('reads the radio and tunes it, inside the amateur bands only', async () => {
  await until('rig', async () => (await get('equipment')).rig.state === 'connected');
  assert.equal((await get('equipment')).rig.mhz, 14.074);
  const tune = (body: object) => fetch(url('rig/tune'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await tune({ mhz: 7.2, mode: 'SSB' })).status, 200);
  assert.deepEqual(rigLog, ['F 7200000', 'M LSB 0']);
  assert.equal((await tune({ mhz: 9.5 })).status, 409);
  assert.equal(rigLog.length, 2);
  await until('new frequency', async () => (await get('equipment')).rig.mhz === 7.2);
});
test('hears MeshCore packets and contacts', async () => {
  await until('mesh contact', async () => (await get('equipment')).mesh.contacts.length === 1);
  const m = (await get('equipment')).mesh;
  assert.equal(m.name, 'SimNode');
  assert.equal(m.contacts[0].name, 'SimRepeater');
  assert.deepEqual([m.packets[0].kind, m.packets[0].snr, m.packets[0].rssi], ['Channel message', 5, -80]);
});
test('logs a contact broadcast by WSJT-X', async () => {
  assert.equal((await get('equipment')).wsjtx.detail, 'Listening on UDP ' + udp);
  const u = (v: number) => { const n = Buffer.alloc(4); n.writeInt32BE(v); return n; };
  const s = (x: string) => Buffer.concat([u(x.length), Buffer.from(x)]);
  const adif = '<EOH><CALL:4>W1AW<QSO_DATE:8>20240102<TIME_ON:6>030400<BAND:3>20m<MODE:3>FT8<GRIDSQUARE:4>FN31<EOR>';
  const c = dgram.createSocket('udp4');
  await new Promise((r) => c.send(Buffer.concat([Buffer.from('adbccbda', 'hex'), u(2), u(12), s('WSJT-X'), s(adif)]), udp, '127.0.0.1', r));
  c.close();
  await until('log entry', async () => (await get('log')).length === 1);
  assert.equal((await get('log'))[0].call, 'W1AW');
});
test('refuses other hosts, other origins and form posts', async () => {
  assert.equal(await raw('GET', 'config', { Host: 'evil.example' }), 403);
  const body = JSON.stringify({ mhz: 14.1 });
  assert.equal(await raw('POST', 'rig/tune', { Host: '127.0.0.1', Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body), 403);
  assert.equal(await raw('POST', 'rig/tune', { Host: '127.0.0.1', 'Content-Type': 'text/plain' }, body), 415);
  assert.equal(await raw('GET', 'geo/constructor', { Host: '127.0.0.1' }), 404);
});
test('rejects bad settings without losing the good ones', async () => {
  const r = await fetch(url('config'), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ callsign: 'nope!', lat: 1, lon: 1 }) });
  assert.equal(r.status, 400);
  assert.equal((await get('config')).station.callsign, 'K1ABC');
});
