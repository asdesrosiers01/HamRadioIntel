// Runs the real server against simulated radios. No Internet needed.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fakeMesh, fakeRig, freeUdp, startServer, until, sendUdp, wsjtxPacket, wsjtxText, type TestServer } from './helpers.ts';

let s: TestServer;
let udp = 0;
let rig: Awaited<ReturnType<typeof fakeRig>>;
let mesh: Awaited<ReturnType<typeof fakeMesh>>;
before(async () => {
  [rig, mesh, udp] = [await fakeRig(), await fakeMesh(), await freeUdp()];
  s = await startServer({ integrations: {
    rigctld: { enabled: true, host: '127.0.0.1', port: rig.port, allowTune: true }, wsjtx: { enabled: true, port: udp }, meshcore: { enabled: true, transport: 'tcp', host: '127.0.0.1', port: mesh.port },
  } });
});
after(async () => { await s.stop(); rig.close(); mesh.close(); });

test('reads the radio and tunes it, inside the amateur bands only', async () => {
  await until('rig', async () => (await s.get('equipment')).rig.state === 'connected');
  assert.equal((await s.get('equipment')).rig.mhz, 14.074);
  const r = await s.send('rig/tune', 'POST', { mhz: 7.2, mode: 'SSB', info: 'CQ' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, note: '' });
  assert.deepEqual(rig.log, ['F 7200000', 'M LSB 0']);
  assert.equal((await s.send('rig/tune', 'POST', { mhz: 9.5 })).status, 409);
  assert.equal(rig.log.length, 2);
  await until('new frequency', async () => (await s.get('equipment')).rig.mhz === 7.2);
});
test('hears MeshCore packets and contacts', async () => {
  await until('mesh contact', async () => (await s.get('equipment')).mesh.contacts.length === 1);
  const m = (await s.get('equipment')).mesh;
  assert.equal(m.name, 'SimNode');
  assert.equal(m.contacts[0].name, 'SimRepeater');
  assert.deepEqual([m.packets[0].kind, m.packets[0].snr, m.packets[0].rssi], ['Channel message', 5, -80]);
});
test('logs a contact broadcast by WSJT-X', async () => {
  assert.equal((await s.get('equipment')).wsjtx.detail, 'Listening on UDP ' + udp);
  const adif = '<EOH><CALL:4>W1AW<QSO_DATE:8>20240102<TIME_ON:6>030400<BAND:3>20m<MODE:3>FT8<GRIDSQUARE:4>FN31<EOR>';
  await sendUdp(udp, wsjtxPacket(12, wsjtxText(adif)));
  await until('log entry', async () => (await s.get('log')).length === 1);
  const [q] = await s.get('log');
  assert.deepEqual([q.call, q.grid, q.sources], ['W1AW', 'FN31', { wsjtx: '' }]);
  assert.equal((await s.get('equipment')).wsjtx.state, 'connected');
});
test('every link is listed with its state', async () => {
  const names = (await s.get('equipment')).links.map((l: any) => l.name);
  for (const n of ['HF radio', 'WSJT-X', 'MeshCore']) assert.ok(names.includes(n), n);
});
test('refuses other hosts, other origins, form posts and writes without the page header', async () => {
  assert.equal((await s.raw('GET', 'config', { Host: 'evil.example' })).status, 403);
  const body = JSON.stringify({ mhz: 14.1 });
  const json = { Host: '127.0.0.1', 'Content-Type': 'application/json' };
  assert.equal((await s.raw('POST', 'rig/tune', { ...json, 'X-HRI': '1', Origin: 'https://evil.example' }, body)).status, 403);
  assert.equal((await s.raw('POST', 'rig/tune', { Host: '127.0.0.1', 'Content-Type': 'text/plain' }, body)).status, 415);
  assert.equal((await s.raw('POST', 'rig/tune', json, body)).status, 403);
  assert.equal((await s.raw('GET', 'geo/constructor', { Host: '127.0.0.1' })).status, 404);
  assert.equal((await s.raw('POST', 'log', { ...json, 'X-HRI': '1' }, '{bad')).status, 400);
});
test('rejects bad settings without losing the good ones', async () => {
  assert.equal((await s.send('config', 'PUT', { callsign: 'nope!', lat: 1, lon: 1 })).status, 400);
  assert.equal((await s.get('config')).station.callsign, 'N0CALL');
});
test('a second copy on the same port ends without opening a radio', async () => {
  const before = mesh.seen.connections;
  await assert.rejects(startServer({ integrations: { meshcore: { enabled: true, transport: 'tcp', host: '127.0.0.1', port: mesh.port } }, env: { HRI_PORT: String(s.port) } }), /Could not start/);
  assert.equal(mesh.seen.connections, before);
});
test('a section save does not reconnect the radios; their own settings do', async () => {
  const before = mesh.seen.connections;
  assert.equal((await s.send('settings/aurora', 'PUT', { kp: 7 })).status, 200);
  assert.equal((await s.send('config', 'PUT', { notify: { minElevation: 20 } })).status, 200);
  assert.equal(mesh.seen.connections, before);
  const { integrations } = (await s.get('config')).station;
  assert.equal((await s.send('config', 'PUT', { integrations: { meshcore: { ...integrations.meshcore, path: 'COM99' } } })).status, 200);
  await until('mesh reconnect', () => mesh.seen.connections === before + 1);
  assert.equal((await s.get('config')).station.integrations.rigctld.enabled, true);
});
