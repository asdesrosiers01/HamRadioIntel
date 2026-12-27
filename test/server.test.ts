// Runs the real server against simulated radios. No Internet needed.
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { ownAddress } from '../server/links/wsjtx.ts';
import { fakeMesh, fakeRig, freeUdp, startServer, until, sendUdp, wsjtxPacket, wsjtxText, type TestServer } from './helpers.ts';

let s: TestServer;
let udp = 0;
let rig: Awaited<ReturnType<typeof fakeRig>>;
let mesh: Awaited<ReturnType<typeof fakeMesh>>;
before(async () => {
  [rig, mesh, udp] = [await fakeRig(), await fakeMesh(), await freeUdp()];
  s = await startServer({ integrations: {
    rigctld: { enabled: true, host: '127.0.0.1', port: rig.port, allowTune: true }, wsjtx: { enabled: true, port: udp }, meshcore: { enabled: true, transport: 'tcp', host: '127.0.0.1', port: mesh.port },
  }, settings: { privileges: { licence: 'general' } } });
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
test('a contact from the air never confirms anything', async () => {
  const contact = '<CALL:4>W1AW<QSO_DATE:8>20240102<TIME_ON:6>030400<BAND:3>20m<MODE:3>FT8<STATE:2>CT<LOTW_QSL_RCVD:1>Y<CREDIT_GRANTED:9>DXCC:CARD<EOR>';
  await sendUdp(udp, wsjtxPacket(12, wsjtxText('<PROGRAMID:16>LoTW qslcards.ph<EOH><DXCC:3>291<BAND:3>20m<EOR>')));
  await sendUdp(udp, wsjtxPacket(12, wsjtxText('<EOH>' + contact)));
  await until('the merge', async () => (await s.get('log'))[0].state === 'CT');
  const all = await s.get('log');
  assert.deepEqual([all.length, all[0].confirmed], [1, []]);
  await assert.rejects(access(path.join(s.dir, 'data', 'credits.json')));
});
test('WSJT-X on another computer is told apart from this one', () => {
  for (const list of Object.values(os.networkInterfaces())) for (const i of list ?? []) assert.ok(ownAddress(i.address), i.family);
  assert.deepEqual([ownAddress('127.0.0.1'), ownAddress('192.0.2.1'), ownAddress('')], [true, false, false]);
});
test('a contact that could not be saved stays on show, and open pages are told', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hri-'));
  await mkdir(path.join(dir, 'data'));
  await writeFile(path.join(dir, 'data', 'log.json'), '[{"call":');
  const port = await freeUdp();
  const x = await startServer({ dir, integrations: { wsjtx: { enabled: true, port } } });
  try {
    const page = await x.live();
    await sendUdp(port, wsjtxPacket(12, wsjtxText('<EOH><CALL:4>W1AW<QSO_DATE:8>20240102<TIME_ON:6>030400<BAND:3>20m<MODE:3>FT8<EOR>')));
    await until('the message', () => page.named('log').length === 1);
    const lost = /A contact was not saved at \d\d:\d\d: The saved logbook could not be read/;
    assert.match(page.named('log')[0].error, lost);
    const hz = Buffer.alloc(8);
    hz.writeBigUInt64BE(14074000n);
    await sendUdp(port, wsjtxPacket(1, hz, wsjtxText('FT8'), wsjtxText(''), wsjtxText(''), wsjtxText('FT8'), Buffer.from([0, 0])));
    await until('the status', async () => (await x.get('equipment')).wsjtx.mhz === 14.074);
    const { state, detail } = (await x.get('equipment')).wsjtx;
    assert.equal(state, 'connected');
    assert.match(detail, lost);
    assert.match(x.output(), /WSJT-X: A contact was not saved/);
  } finally { await x.stop(); }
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
test('data and live streams are not given to pages of other sites', async () => {
  const from = (p: string, h: Record<string, string>) => s.raw('GET', p, h).then((r) => r.status);
  for (const h of [{ 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { Origin: 'https://evil.example' }, { Origin: 'null' }] as Record<string, string>[]) {
    assert.deepEqual([await from('config', h), await from('/API/config', h), (await s.live(h)).status], [403, 403, 403], JSON.stringify(h));
  }
  const mine: Record<string, string>[] = [{}, { 'Sec-Fetch-Site': 'same-origin' }, { 'Sec-Fetch-Site': 'none' }, { Origin: 'http://127.0.0.1:' + s.port }];
  for (const h of mine) { const page = await s.live(h); assert.deepEqual([await from('config', h), page.status], [200, 200]); page.close(); }
  assert.equal(await from('/', { 'Sec-Fetch-Site': 'cross-site' }), 404, 'a link to the page itself is let through (these tests have no page to show)');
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
