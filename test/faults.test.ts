// Faults that once stopped the server, froze a value or showed a false state.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { after, mock, test } from 'node:test';
import express from 'express';
import { noAlerts, type RuleStatus } from '../shared/notices.ts';
import { decimal } from '../shared/number.ts';
import { listen, sleep, startServer, until, type Fixture, type TestServer } from './helpers.ts';

process.env.HRI_HEARTBEAT_MS = '100';
const { mountLive, push } = await import('../server/core/live.ts');
const { pagesOpen } = await import('../server/core/exchange.ts');
const { memo } = await import('../server/cache.ts');
const { rigctld } = await import('../server/links/rig.ts');
const { meshcore } = await import('../server/links/mesh.ts');
const { equipment, set } = await import('../server/links/state.ts');

const servers: TestServer[] = [];
after(async () => { for (const s of servers) await s.stop(); });

test('a page that stopped reading and is no longer allowed does not stop the server', async () => {
  let allowed = true;
  const app = express();
  let res!: http.ServerResponse;
  app.use((_q, r, next) => { res = r; next(); });
  mountLive(app, () => allowed);
  const server = http.createServer(app);
  const port = await listen(server);
  const c = net.connect(port, '127.0.0.1');
  c.on('error', () => {});
  c.write('GET /api/live HTTP/1.1\r\nHost: x\r\n\r\n');
  await once(c, 'readable');
  assert.equal(pagesOpen(), 1);
  // The page reads nothing. Fill the buffers on the way to it, until some stays unsent, but less than the server puts up with.
  // An error in the stream would then end this test process.
  c.pause();
  const big = 'x'.repeat(100000);
  await until('something unsent', async () => { push('decode', big); await sleep(5); return res.writableLength > 0; });
  assert.equal(res.destroyed, false);
  allowed = false;
  await until('the end of the stream', () => res.writableEnded || res.destroyed);
  for (let i = 0; i < 5; i++) { push('decode', big); await sleep(50); }
  assert.equal(pagesOpen(), 0);
  c.destroy();
  server.close();
});

test('a remembered result does not outlive a clock that was set back', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1, 12) });
  try {
    let made = 0;
    const get = () => memo('test-clock', 60, async () => ++made);
    await get();
    assert.equal(await get(), 1);
    mock.timers.setTime(Date.UTC(2026, 0, 1, 7));
    assert.equal(await get(), 2);
    assert.equal(await get(), 2);
  } finally { mock.timers.reset(); }
});

test('a radio link that was turned off stays off', async () => {
  // Answers late, so that a command is always waiting when the link is stopped.
  const s = net.createServer((c) => { c.on('error', () => {}); c.on('data', (d) => { setTimeout(() => { if (!c.destroyed) c.write(d.toString().startsWith('f') ? '14074000\n' : 'USB\n2400\n'); }, 150); }); });
  const port = await listen(s);
  for (const ms of [60, 220, 400]) {
    const stop = rigctld('127.0.0.1', port);
    await sleep(ms);
    stop();
    set('rig', { state: 'off', detail: undefined });
    await sleep(300);
    assert.deepEqual([equipment.rig.state, equipment.rig.detail], ['off', undefined], ms + ' ms');
  }
  s.close();
});

test('the MeshCore link notices a radio that vanished', async () => {
  const s = net.createServer((c) => { c.on('error', () => {}); });
  const port = await listen(s);
  const kept: unknown[][] = [];
  const real = net.Socket.prototype.setKeepAlive;
  net.Socket.prototype.setKeepAlive = function (this: net.Socket, ...a: any[]) { kept.push(a); return (real as any).apply(this, a); } as any;
  const stop = meshcore({ transport: 'tcp', host: '127.0.0.1', port });
  try {
    await until('connected', () => equipment.mesh.state === 'connected');
    assert.deepEqual(kept, [[true, 30000]]);
  } finally { net.Socket.prototype.setKeepAlive = real; stop(); s.close(); }
});

test('valid JSON in another form is a failed feed, and takes nothing else away', async () => {
  const odd = { error: 'maintenance' };
  const fixtures: Fixture[] = [
    { match: 'products/alerts.json', body: odd }, { match: 'planetary-k-index', body: [{ time_tag: '2026-01-01T00:00:00', Kp: 3 }] }, { match: '10cm-flux', body: [{ flux: 150 }] },
    { match: 'api.pota.app', body: odd }, { match: 'dxsummit', body: odd }, { match: 'wspr.live', body: odd },
  ];
  const s = await startServer({ fixtures });
  servers.push(s);
  const solar = await s.get('solar');
  assert.deepEqual([solar.kp, solar.sfi, solar.alerts], [3, 150, []]);
  assert.equal((await s.raw('GET', 'prop/grid?band=20m')).status, 200);
  for (const p of ['pota', 'dx', 'spots/heat']) assert.match((await s.raw('GET', p)).json.error, /is unavailable: The reply was not in the expected form/, p);
  const feeds = (await s.get('status')).feeds;
  for (const n of ['NOAA alerts', 'Parks on the Air', 'DX Summit cluster', 'WSPR.live']) assert.equal(feeds.find((f: any) => f.feed === n).ok, false, n);
});

test('numbers with a comma are read, and anything else is refused', () => {
  assert.deepEqual(['41,2345', '41.2345', ' -96,5 ', '+3', '.5', '7.'].map(decimal), [41.2345, 41.2345, -96.5, 3, 0.5, 7]);
  for (const t of ['', '-', ',', '41,23,45', '1.234,5', '41N', '41 14', '1e3', '0x10', 'NaN', 'Infinity']) assert.ok(Number.isNaN(decimal(t)), t);
});

test('without alerts, the page says what was not checked', () => {
  const rule = (name: string, state: RuleStatus['state'], more: Partial<RuleStatus> = {}): RuleStatus => ({ kind: name, name, state, checkedAt: 1, okAt: state === 'ok' ? 5 : null, reason: '', ...more });
  const nets = rule('Nets', 'ok', { local: true, okAt: 1 });
  const say = (...r: RuleStatus[]) => noAlerts(r, 0, String);
  assert.equal(say(nets, rule('Aurora', 'unknown')), 'No source outside this computer could be checked.');
  assert.equal(say(nets, rule('Aurora', 'ok'), rule('Lightning', 'unknown')), 'No active alerts from the sources that could be read. Checked 5.');
  assert.equal(say(nets, rule('Aurora', 'ok'), rule('Lightning', 'waiting')), 'No active alerts. Checked 5. Not checked yet: Lightning.');
  assert.equal(say(nets, rule('Aurora', 'waiting')), 'Checking…');
  assert.equal(say(nets, rule('Aurora', 'off')), 'Nothing is being checked for alerts, except: Nets.');
  assert.equal(say(rule('Aurora', 'off')), 'Nothing is being checked for alerts.');
  assert.equal(noAlerts([rule('Aurora', 'ok')], 1, String), 'No other active alerts. Checked 5.');
});
