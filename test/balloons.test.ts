// Balloons: made-up data only. Nothing here contacts SondeHub.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, mock, test } from 'node:test';
import { GAP, section, sourceProblem, type Balloon, type BalloonsReply, type Settings } from '../shared/features/balloons.ts';
import { destination, distanceKm } from '../shared/geo.ts';
import { defaultsOf } from '../shared/sections.ts';
import type { BalloonFix } from '../server/core/exchange.ts';
import { Blocked } from '../server/core/supervise.ts';
import { decoder, encode, runMqtt, webSocket, type Events, type Packet, type Transport } from '../server/features/balloons/mqtt.ts';
import { balloonVerdict, type Sources } from '../server/features/balloons/rule.ts';
import { emptyState, step } from '../server/notices/engine.ts';
import { assertPrivate, listen, startServer, STATION, until } from './helpers.ts';

const dir = await mkdtemp(path.join(os.tmpdir(), 'hri-'));
process.env.HRI_CONFIG = path.join(dir, 'station.json');
process.env.HRI_DATA_DIR = path.join(dir, 'data');
await writeFile(process.env.HRI_CONFIG, JSON.stringify(STATION));
const { createReader, parseFrames, parsePredictions, MAX_WATCHED } = await import('../server/features/balloons/sondehub.ts');
const { feature } = await import('../server/features/balloons/index.ts');
const { exchange } = await import('../server/core/exchange.ts');
const { loadConfig } = await import('../server/config.ts');
await loadConfig();
after(() => rm(dir, { recursive: true, force: true }));

const MIN = 60000;
const HERE = { lat: STATION.lat, lon: STATION.lon };
const DEFAULTS = defaultsOf(section) as unknown as Settings;
const MILE = 1.609344;
const realFetch = globalThis.fetch;
const setTimeoutReal = globalThis.setTimeout;
/** Waits without timers, which some tests replace. */
const soon = async (what: string, f: () => unknown) => { for (let i = 0; i < 20000; i++) { if (f()) return; await new Promise((r) => setImmediate(r)); } assert.fail('Timed out: ' + what); };
const idle = async () => { for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r)); };

// --- MQTT ---------------------------------------------------------------------------------------------
const len = (n: number): number[] => (n < 128 ? [n] : [(n % 128) | 128, ...len(Math.floor(n / 128))]);
const publish = (topic: string, data: unknown, qos = 0) => {
  const t = Buffer.from(topic);
  const body = Buffer.concat([Buffer.from([t.length >> 8, t.length & 255]), t, Buffer.from(qos ? [0, 7] : []), Buffer.from(typeof data === 'string' ? data : JSON.stringify(data))]);
  return Buffer.concat([Buffer.from([0x30 | (qos << 1), ...len(body.length)]), body]);
};
const CONNACK = Buffer.from([0x20, 2, 0, 0]);
const suback = (id: number, n: number) => Buffer.from([0x90, 2 + n, id >> 8, id & 255, ...Array(n).fill(0)]);

test('MQTT: connect and subscribe are written as the standard says', () => {
  assert.equal(encode.connect('ab').toString('hex'), '100e00044d5154540402003c00026162');
  assert.equal(encode.subscribe(10, ['a/b', 'c']).toString('hex'), '820c000a0003612f620000016300');
  assert.equal(encode.unsubscribe(1, ['a']).toString('hex'), 'a20500010001' + '61');
  const long = encode.subscribe(1, ['x'.repeat(300)]);
  assert.deepEqual([...long.subarray(0, 3)], [0x82, (305 % 128) | 128, 2]);
});
test('MQTT: messages in pieces, joined, long and too long', () => {
  const big = 'y'.repeat(20000);
  const all = Buffer.concat([publish('sondes/A', '1'), publish('sondes/B', big, 1)]);
  const seen = (out: Packet[]) => out.map((p) => (p.type === 'publish' ? [p.topic, p.payload.length, p.id] : p.type));
  const want = [['sondes/A', 1, 0], ['sondes/B', 20000, 7]];
  assert.deepEqual(seen(decoder()(all)), want);
  const bytes = decoder();
  assert.deepEqual(seen([...all.subarray(0, 300)].flatMap((b) => bytes(Uint8Array.of(b))).concat(bytes(all.subarray(300)))), want);
  assert.throws(() => decoder()(Buffer.from([0x30, ...len(1024 * 1024 + 1)])), /too big/);
  assert.throws(() => decoder()(Buffer.from([0x30, 255, 255, 255, 255, 1])), /Malformed/);
  assert.throws(() => decoder()(Buffer.from([0x30, 3, 0, 9, 65])), /Malformed/, 'a topic longer than its message');
  assert.throws(() => decoder()(Buffer.from([0x20, 0])), /Malformed/);
});
test('MQTT over a real WebSocket on this computer', async () => {
  const got: Buffer[] = [];
  let protocol = '';
  const server = http.createServer();
  let socket!: import('node:stream').Duplex;
  server.on('upgrade', (q, s) => {
    protocol = String(q.headers['sec-websocket-protocol']);
    socket = s;
    s.on('error', () => {});
    s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: mqtt\r\nSec-WebSocket-Accept: ' + createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
    const frame = (b: Buffer) => s.write(Buffer.concat([Buffer.from([0x82, b.length]), b]));
    s.on('data', (d: Buffer) => {
      for (let i = 0; i + 6 <= d.length;) {
        const n = d[i + 1] & 127;
        const m = Buffer.from(d.subarray(i + 6, i + 6 + n).map((x, j) => x ^ d[i + 2 + (j % 4)]));
        i += 6 + n;
        got.push(m);
        if (m[0] === 0x10) frame(CONNACK);
        if (m[0] === 0x82) frame(Buffer.concat([suback(m.readUInt16BE(2), 1), publish('t/1', 'hello')]));
      }
    });
  });
  const port = await listen(server);
  const ctl = new AbortController();
  const heard: string[] = [];
  const run = runMqtt({ url: 'ws://127.0.0.1:' + port + '/', transport: webSocket, clientId: 'x', topics: ['t/#'], signal: ctl.signal, up() {}, message: (t, p) => heard.push(t + ' ' + p) });
  run.catch(() => {});
  await until('the message', () => heard.length === 1);
  assert.deepEqual([heard, protocol, got.map((b) => b[0])], [['t/1 hello'], 'mqtt', [0x10, 0x82]]);
  ctl.abort(new Error('Done'));
  await assert.rejects(run, /Done/);
  socket.destroy();
  server.close();
  await assert.rejects(runMqtt({ url: 'not an address?key=secret', transport: webSocket, clientId: 'x', topics: ['t'], signal: new AbortController().signal, up() {}, message() {} }), (e: Error) => !/secret/.test(e.message));
});

// --- The SondeHub reader ------------------------------------------------------------------------------
const ADDRESS = 'wss://feed.example/mqtt?key=made-up';
const LIST = 'https://api.v2.sondehub.org/sondes?lat=41.2&lon=-97.9&distance=400000&last=3600';
/** A pretend SondeHub. */
function fake() {
  const f = {
    requests: [] as string[], opened: [] as string[], sent: [] as Buffer[], now: null as Events | null, refuse: false,
    reply: (u: string): Response => new Response(u.endsWith('/websocket') ? ADDRESS : '{}'),
    transport: ((url, on) => {
      f.opened.push(url);
      f.now = on;
      queueMicrotask(() => (f.refuse ? on.close() : on.open()));
      return { close() {}, send(b) {
        const d = Buffer.from(b);
        f.sent.push(d);
        if (d[0] === 0x10) on.data(CONNACK);
        if (d[0] === 0x82) on.data(suback(d.readUInt16BE(d[1] > 127 ? 3 : 2), 1));
      } };
    }) as Transport,
    /** Topics of all subscribe (0x82) or unsubscribe (0xa2) packets. */
    topics: (first: number) => f.sent.filter((b) => b[0] === first).flatMap((b) => {
      const out: string[] = [];
      for (let i = (b[1] > 127 ? 3 : 2) + 2; i < b.length;) { const n = b.readUInt16BE(i); out.push(b.toString('utf8', i + 2, i + 2 + n)); i += 2 + n + (first === 0x82 ? 1 : 0); }
      return out;
    }),
    say: (topic: string, data: unknown) => f.now!.data(publish(topic, data)),
  };
  globalThis.fetch = async (u: any) => { f.requests.push(String(u)); return f.reply(String(u)); };
  return f;
}
let n = 0;
let file = '';
let net: ReturnType<typeof fake>;
const stops: AbortController[] = [];
function reader(settings: Partial<Settings> = {}) {
  const states: string[] = [];
  const flights = new Map();
  const r = createReader({ file, settings: { ...DEFAULTS, ...settings }, here: HERE, publicHere: { lat: 41.2, lon: -97.9 }, flights, link: (s, d) => states.push(s + ' ' + d), transport: net.transport });
  const ctl = new AbortController();
  stops.push(ctl);
  const open = () => { const p = r.open(ctl.signal, { up: (d, s) => states.push((s ?? 'connected') + ' ' + d), alive() {} }); p.catch(() => {}); return p; };
  const up = async () => { void open(); await soon('connection', () => states.some((s) => s.startsWith('connected'))); };
  return { r, flights, states, open, ctl, up };
}
beforeEach(() => { file = path.join(dir, 'sonde' + n++ + '.json'); net = fake(); });
afterEach(() => { for (const c of stops.splice(0)) c.abort(new Error('Test over')); mock.timers.reset(); globalThis.fetch = realFetch; });

const at = (km: number, bearing = 90) => destination(HERE, bearing, km);
const frame = (serial: string, km = 50, more: object = {}) => ({ serial, type: 'RS41', subtype: 'RS41-SG', ...at(km), alt: 12000, vel_v: 5, frequency: 403.5, time_received: new Date().toISOString(), ...more });

test('positions are read from one object, a list or a table, and bad ones are dropped', () => {
  const now = Date.now();
  assert.equal(parseFrames('radiosonde', frame('S1'), now).length, 1);
  assert.equal(parseFrames('radiosonde', [frame('S1'), frame('S2')], now).length, 2);
  assert.equal(parseFrames('radiosonde', { S1: frame('S1') }, now).length, 1);
  const bad = [{ lat: 0, lon: 0 }, { lat: 91 }, { lat: null }, { lon: 'x' }, { lat: undefined }, { time_received: 'soon' }, { time_received: undefined, datetime: undefined }, { time_received: '2099-01-01T00:00:00Z' }, { time_received: '2001-01-01T00:00:00Z' }, { serial: 5 }, { serial: 'a/b' }, { serial: '' }];
  for (const b of bad) assert.deepEqual(parseFrames('radiosonde', frame('S1', 50, b), now), [], JSON.stringify(b));
  for (const b of [null, 5, 'x', [], {}, [null, 3, ['a']], { a: null }]) assert.deepEqual(parseFrames('radiosonde', b, now), []);
  const [f] = parseFrames('radiosonde', frame('S1', 50, { alt: -9999, vel_v: null, tx_frequency: 404.1 }), now);
  assert.deepEqual([f.altM, f.climbMs, f.mhz, f.type], [null, null, 404.1, 'RS41-SG']);
  assert.equal(parseFrames('radiosonde', frame('S1', 50, { frequency: 'none' }), now)[0].mhz, null);
  assert.equal(parseFrames('amateur', { ...frame('x'), payload_callsign: 'N0CALL-11' }, now)[0].id, 'N0CALL-11');
  // No zone means UTC, and the GPS time does not count.
  assert.equal(parseFrames('radiosonde', frame('S1', 50, { time_received: new Date(now - MIN).toISOString().slice(0, -1), datetime: '2001-01-01T00:00:00Z' }), now)[0].time, now - MIN);
});
test('a prediction in another form is not shown', () => {
  const p = { vehicle: 'S1', latitude: 1, longitude: 2, landed: 0, data: '[{"time":1700000000,"lat":1,"lon":2},{"time":1700003600,"lat":41,"lon":-97}]' };
  assert.deepEqual(parsePredictions(p), [{ id: 'S1', landed: false, landing: { lat: 41, lon: -97, time: 1700003600000 } }]);
  for (const data of ['{bad', '[]', '{}', '[null]', '[{"lat":0,"lon":0}]', [1], null, undefined]) assert.equal(parsePredictions({ ...p, data })[0].landing, null, String(data));
  assert.deepEqual([null, 'x', {}, { vehicle: '#' }].flatMap(parsePredictions), []);
});
test('watches a balloon in range once, stops when it lands or leaves, and never publishes', async () => {
  const t = reader();
  await t.up();
  assert.deepEqual(net.topics(0x82), ['sondes-new/#', 'amateur-new/#']);
  // Older than the next position, also when all of this runs within one millisecond.
  const early = { time_received: new Date(Date.now() - 2000).toISOString() };
  net.say('sondes-new/S1', frame('S1', 50, early));
  net.say('sondes-new/S1', [frame('S1', 50, early), frame('S1', 50, early)]);
  net.say('sondes-new/S2', frame('S2', 500));
  for (const s of ['a#', '+', 'a/b', '#']) net.say('sondes-new/x', frame(s));
  net.say('sondes-new/x', 'not json');
  assert.deepEqual([[...t.flights.keys()], net.topics(0x82).slice(2)], [['radiosonde:S1'], ['sondes/S1', 'prediction/S1']]);

  net.say('sondes/S1', frame('S1', 450, { time_received: new Date(Date.now() + 1000).toISOString() }));
  assert.deepEqual([net.topics(0xa2), t.flights.size], [['sondes/S1', 'prediction/S1'], 0], 'out of range');

  net.say('amateur-new/B1', { ...frame(''), payload_callsign: 'B1' });
  net.say('amateur-prediction/B1', { vehicle: 'B1', landed: 1, data: '[]' });
  assert.deepEqual(net.topics(0xa2).slice(2), ['amateur/B1', 'amateur-prediction/B1'], 'landed');
  net.now!.data(publish('sondes-new/S3', frame('S3'), 1));
  assert.ok(net.sent.some((b) => b[0] === 0x40), 'a message that asks for a receipt gets one');
  assert.ok(net.sent.length > 5 && net.sent.every((b) => b[0] >> 4 !== 3), 'no PUBLISH');
});
test('watches at most 50, the nearest ones', async () => {
  const t = reader();
  await t.up();
  for (let i = 0; i < 60; i++) net.say('sondes-new/x', frame('S' + i, 300 - i));
  assert.deepEqual([t.r.watched().length, t.r.watched().includes('radiosonde:S59'), t.r.watched().includes('radiosonde:S0')], [MAX_WATCHED, true, false]);
  assert.equal(net.topics(0x82).length - net.topics(0xa2).length, 2 + 2 * MAX_WATCHED);
});
test('silence: forgets a balloon after an hour, and reconnects once after 10 minutes', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  const t = reader();
  const first = t.open();
  await soon('connection', () => t.states.length > 0);
  net.say('sondes-new/S1', frame('S1'));
  const minutes = (m: number) => { for (let i = 0; i < m * 6; i++) { mock.timers.tick(10000); net.now!.data(Buffer.from([0xd0, 0])); } };
  minutes(11);
  await assert.rejects(first, /Nothing heard for 10 minutes/);
  let ended = false;
  t.open().catch(() => { ended = true; });
  await soon('second connection', () => net.opened.length === 2 && net.topics(0x82).filter((x) => x === 'sondes/S1').length === 2);
  minutes(25);
  await idle();
  assert.deepEqual([ended, net.opened.length, t.states.at(-1)!.split(' ')[0]], [false, 2, 'quiet']);
  assert.ok(t.r.health().since !== null);
  minutes(30);
  t.r.sweep();
  assert.deepEqual([t.flights.size, net.topics(0xa2)], [0, ['sondes/S1', 'prediction/S1']]);
  net.say('sondes-new/S2', frame('S2'));
  assert.deepEqual([t.r.health().since, t.states.at(-1)], [null, 'connected Following 1 balloon']);
});
test('a dead connection without answers to pings ends', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  const t = reader();
  const p = t.open();
  await soon('connection', () => t.states.length > 0);
  for (let i = 0; i < 12; i++) mock.timers.tick(10000);
  await assert.rejects(p, /went silent/);
  assert.ok(net.sent.some((b) => b[0] === 0xc0));
});
test('the start query and the address are kept for 30 minutes, also after a restart', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  net.reply = (u) => new Response(u.endsWith('/websocket') ? ADDRESS : JSON.stringify({ S9: frame('S9') }));
  const a = reader();
  a.open();
  await soon('connection', () => a.states.some((s) => s.startsWith('connected')));
  assert.deepEqual(net.requests, [LIST, 'https://api.v2.sondehub.org/sondes/websocket']);
  assert.deepEqual([[...a.flights.keys()], net.topics(0x82).includes('sondes/S9')], [['radiosonde:S9'], true]);
  a.ctl.abort(new Error('Stopped'));
  const b = reader();
  b.open();
  await soon('connection', () => b.states.some((s) => s.startsWith('connected')));
  assert.deepEqual([net.requests.length, net.opened], [2, [ADDRESS, ADDRESS]]);
  b.ctl.abort(new Error('Stopped'));

  // Refused: the old address is tried until a new one may be asked for.
  net.refuse = true;
  const c = reader();
  for (let i = 0; i < 3; i++) await assert.rejects(c.open(), /Could not connect/);
  assert.equal(net.requests.length, 2);
  mock.timers.tick(31 * MIN);
  await assert.rejects(c.open(), /Could not connect/);
  // This reader never got the start list, so it asks for that again too, now that it may.
  assert.deepEqual(net.requests.slice(2), [LIST, 'https://api.v2.sondehub.org/sondes/websocket']);
});
test('a start query that failed is made again, and until then nothing found is not "no balloons"', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  net.reply = (u) => (u.endsWith('/websocket') ? new Response(ADDRESS) : new Response('oops', { status: 500 }));
  const t = reader();
  const lists = () => net.requests.filter((u) => u === LIST).length;
  const verdict = () => balloonVerdict([], { aprs: { state: 'off', reason: '' }, sondehub: { on: true, ...t.r.health(), reason: '' } }, DEFAULTS, Date.now());
  const minutes = async (m: number) => { for (let i = 0; i < m; i++) { for (let j = 0; j < 6; j++) { mock.timers.tick(10000); net.now!.data(Buffer.from([0xd0, 0])); } net.say('prediction/other', []); await new Promise((r) => setTimeoutReal(r, 5)); } };
  t.open();
  await soon('connection', () => t.states.some((s) => s.startsWith('connected')));
  assert.deepEqual([lists(), t.r.health().since, verdict()], [1, null, { state: 'unknown', reason: GAP }]);
  await minutes(28);
  assert.equal(lists(), 1, 'not before 30 minutes');
  net.reply = () => new Response(JSON.stringify({ S9: frame('S9') }));
  await minutes(4);
  // The clock is pretended but the files are real, so this can take a moment.
  await soon('the second query', () => !t.r.health().gap);
  assert.deepEqual([lists(), [...t.flights.keys()], verdict().state, net.opened.length], [2, ['radiosonde:S9'], 'ok', 1]);
  await minutes(35);
  assert.equal(lists(), 2, 'an answered query is not repeated');

  // Away for three hours: balloons launched meanwhile were never announced here.
  net.now!.close();
  await idle();
  mock.timers.tick(180 * MIN);
  assert.equal(t.r.health().gap, true);
  t.open();
  await soon('the third query', () => lists() === 3 && net.opened.length === 2);
  await soon('up again', () => t.r.health().since === null && !t.r.health().gap);
});
test('a damaged saved file is no obstacle, and a failed request counts', async () => {
  await writeFile(file, '{"address":5,"addressAt":"x","notBefore":1e99');
  net.reply = (u) => (u.endsWith('/websocket') ? new Response('<html>') : new Response('oops', { status: 500 }));
  const t = reader();
  await assert.rejects(t.open(), /no usable address/);
  t.open();
  await soon('waiting', () => t.states.some((s) => /^waiting .*every 30 minutes/.test(s)));
  assert.equal(net.requests.length, 2);
});
test('403 stops the reader, 429 makes it wait at least 10 minutes', async () => {
  net.reply = () => new Response('', { status: 403 });
  await assert.rejects(reader().open(), (e) => e instanceof Blocked && /refused this connection/.test(e.message));

  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  file += '2';
  net.reply = () => new Response('', { status: 429, headers: { 'retry-after': '5' } });
  const t = reader();
  await assert.rejects(t.open(), /asked us to wait/);
  assert.ok(JSON.parse(await readFile(file, 'utf8')).notBefore >= Date.now() + 10 * MIN);
  net.reply = () => new Response(ADDRESS);
  const asked = net.requests.length;
  const again = reader();
  again.open();
  await soon('waiting', () => again.states.length > 0);
  mock.timers.tick(9.9 * MIN);
  await idle();
  assert.equal(net.requests.length, asked, 'not before 10 minutes, even after a restart');
  mock.timers.tick(MIN);
  await soon('the next request', () => net.requests.length > asked);
});

// --- The alert ----------------------------------------------------------------------------------------
const NOW = Date.now();
const balloon = (miles: number, more: Partial<Balloon> = {}): Balloon => ({
  id: 'S1', kind: 'radiosonde', source: 'SondeHub', strength: 'likely', ...at(miles * MILE, 270), altM: 16000, climbMs: 5, phase: 'climbing', mhz: 403.5, type: 'RS41', time: NOW - MIN,
  km: miles * MILE, miles, bearing: 270, track: [], landing: null, ...more,
});
const UP: Sources = { aprs: { state: 'ok', reason: '' }, sondehub: { on: true, since: null, never: false, reason: '' } };
const found = (b: Balloon, s: Partial<Settings> = {}) => { const v = balloonVerdict([b], UP, { ...DEFAULTS, ...s }, NOW); return v.state === 'ok' ? v.findings : assert.fail(v.state); };

test('alerts inside the distance, for fresh positions only', () => {
  assert.deepEqual([found(balloon(49)).length, found(balloon(51)).length], [1, 0]);
  assert.deepEqual([found(balloon(49, { time: NOW - 9 * MIN })).length, found(balloon(49, { time: NOW - 11 * MIN })).length], [1, 0]);
  const [f] = found(balloon(32));
  assert.deepEqual([f.title, f.level, f.key], ['Balloon 32 miles west', 'notice', 'radiosonde:S1']);
  assert.match(f.body, /RS41.*\n52,493 ft \(16,000 m\), climbing\n403\.500 MHz\nHeard at/s);
  assert.match(found(balloon(32, { altM: null, mhz: null, phase: 'unknown' }))[0].body, /height unknown\nfrequency unknown/);
  assert.equal(found(balloon(32), { alertOn: false }).length, 0);
});
test('one alert for each balloon, also after a restart', () => {
  const settings = { on: true, quietOn: false, quietFrom: '22:00', quietTo: '07:00', through: [], maxPerHour: 60, kinds: ['balloon'] };
  const check = (state: any, b: Balloon[], now: number) => step(state, [{ kind: 'balloon', clearMinutes: 60, verdict: balloonVerdict(b, UP, DEFAULTS, now) }], settings, now);
  let r = check(emptyState(), [balloon(40)], NOW);
  let popups = r.popups.length;
  for (let i = 1; i <= 5; i++) { r = check(JSON.parse(JSON.stringify(r.state)), [balloon(40 - i, { time: NOW + i * MIN })], NOW + i * MIN); popups += r.popups.length; }
  assert.deepEqual([popups, r.state.active.length], [1, 1]);
  assert.equal(check(r.state, [balloon(30), balloon(30, { id: 'S2' })], NOW + 6 * MIN).popups.length, 1);
});
test('a landing alert only when asked for, and named a prediction', () => {
  const b = balloon(90, { landing: { ...at(10), time: NOW + 30 * MIN, miles: 6 } });
  assert.equal(found(b).length, 0);
  const [f] = found(b, { landingAlert: true });
  assert.match(f.title, /^Predicted landing 6 miles away/);
  assert.match(f.body, /This is a prediction/);
  assert.equal(found({ ...b, landing: { ...b.landing!, time: NOW - 1 } }, { landingAlert: true }).length, 0);
  assert.equal(found({ ...b, phase: 'landed' }, { landingAlert: true }).length, 0);
});
test('no source is off, and a source that cannot be read is not "no balloons"', () => {
  const v = (aprs: Sources['aprs']['state'], sondehub: Partial<Sources['sondehub']>, list: Balloon[] = []) => balloonVerdict(list, { aprs: { state: aprs, reason: '' }, sondehub: { ...UP.sondehub, ...sondehub } }, DEFAULTS, NOW);
  assert.deepEqual(v('off', { on: false }), { state: 'off', reason: 'No balloon source is on' });
  assert.equal(v('off', { since: NOW - 21 * MIN }).state, 'unknown');
  assert.equal(v('off', { since: NOW - 19 * MIN }).state, 'ok');
  assert.equal(v('off', { since: NOW, never: true }).state, 'unknown');
  assert.equal(v('unknown', { on: false }).state, 'unknown');
  assert.equal(v('unknown', { on: false }, [balloon(10)]).state, 'ok');
  assert.equal(v('ok', { on: false }).state, 'ok');
});
test('APRS balloons: possible ones are listed, and alert only if asked for', async () => {
  const before = exchange.aprsBalloons;
  try {
    const now = Date.now();
    const fix = (id: string, more: Partial<BalloonFix> = {}): BalloonFix => ({ id, ...at(30), altM: 9000, climbMs: -4, time: now - MIN, strength: 'likely', heard: 'radio', comment: '', ...more });
    exchange.aprsBalloons = () => ({ state: 'ok', reason: '', fixes: [fix('N0CALL-11', { strength: 'possible' }), fix('BAD', { lat: NaN }), fix('ZERO', { lat: 0, lon: 0 }), fix('OLD', { time: now - 90 * MIN }), fix('LATE', { time: NaN })] });
    let route!: () => BalloonsReply;
    feature.routes!({ get: (_p, f) => { route = f as any; }, post() {}, put() {} });
    const r = route();
    assert.deepEqual([r.balloons.map((b) => [b.id, b.strength, b.phase]), r.sources.aprs, r.sources.sondehub], [[['N0CALL-11', 'possible', 'falling']], 'on', 'off']);
    assert.ok(Math.abs(r.balloons[0].km - distanceKm(HERE, at(30))) < 0.01 && r.balloons[0].track.length === 1);
    assert.deepEqual(await feature.rules![0].check(now, new AbortController().signal), { state: 'ok', findings: [] });
    assert.equal(found(balloon(20, { strength: 'possible' }), { possibleToo: true }).length, 1);
    exchange.aprsBalloons = () => { throw new Error('An error on purpose'); };
    assert.equal(route().sources.aprs, 'unknown');
  } finally { exchange.aprsBalloons = before; }
});

// --- The whole server and the page --------------------------------------------------------------------
test('with default settings nothing is asked of SondeHub', async () => {
  const s = await startServer();
  try {
    await s.live();
    const r = await s.get<BalloonsReply>('balloons');
    assert.deepEqual([r.balloons, r.sources.aprs, r.sources.sondehub], [[], 'off', 'off']);
    await until('the rule', async () => (await s.get('notices')).rules.some((x: any) => x.kind === 'balloon' && x.state === 'off' && x.reason === 'No balloon source is on'));
    assert.ok(!(await s.requests()).some((u) => /sondehub/i.test(u)));
  } finally { await s.stop(); }
});
test('a refusal blocks SondeHub until the setting changes, and only the rounded location is sent', async () => {
  const s = await startServer({ settings: { balloons: { sondehubOn: true } }, fixtures: [{ match: 'sondehub.org', status: 403 }] });
  try {
    await until('blocked', async () => (await s.get<BalloonsReply>('balloons')).sources.sondehub === 'blocked');
    const asked = async () => (await s.requests()).filter((u) => /sondehub/.test(u)).length;
    assert.equal(await asked(), 1);
    assert.equal((await s.send('settings/balloons', 'PUT', { miles: 60 })).status, 200);
    assert.equal((await s.get<BalloonsReply>('balloons')).sources.sondehub, 'blocked');
    assert.equal((await s.send('settings/balloons', 'PUT', { sondehubOn: false })).status, 200);
    await until('off', async () => (await s.get<BalloonsReply>('balloons')).sources.sondehub === 'off');
    assert.equal(await asked(), 1);
    await assertPrivate(s);
  } finally { await s.stop(); }
});
test('the page credits SondeHub whenever its data is shown', async () => {
  const { createServer } = await import('vite');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  Object.assign(globalThis, { innerWidth: 1200, localStorage: { getItem: () => null, setItem() {} } });
  const vite = await createServer({ server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
  try {
    const { BalloonList } = await vite.ssrLoadModule('/src/features/balloons/BalloonsPanel.tsx');
    const page = await vite.ssrLoadModule('/src/features/balloons/index.ts');
    const { setState } = await vite.ssrLoadModule('/src/store.ts');
    setState({ station: STATION });
    const show = (balloons: Balloon[], sources: Partial<BalloonsReply['sources']>) => renderToStaticMarkup(createElement(BalloonList, { data: { balloons, sources: { aprs: 'on', aprsReason: '', sondehub: 'connected', sondehubDetail: '', ...sources } } }));
    const mine = balloon(32, { landing: { ...at(10), time: null, miles: 6 }, track: [[-97, 41], [-98, 41]] });
    const html = show([mine], {});
    assert.match(html, /href="https:\/\/sondehub\.org".*href="https:\/\/creativecommons\.org\/licenses\/by-sa\/2\.0\/"/);
    assert.match(html, /32 miles west.*Predicted landing 6 miles away/s);
    const aprs = balloon(5, { source: 'APRS', kind: 'aprs' });
    assert.doesNotMatch(show([aprs], { sondehub: 'off' }), /creativecommons/);
    assert.match(show([aprs], { sondehub: 'off' }), /Showing balloons that use APRS only\./);
    assert.match(show([], {}), /No balloons reported\. Coverage depends on volunteer receivers\./);
    assert.match(show([], { aprs: 'off', sondehub: 'off' }), /^<p>Turn on APRS or SondeHub to see balloons\.<\/p>$/);
    assert.match(show([], { sondehub: 'blocked', sondehubDetail: 'SondeHub refused this connection.' }), /refused this connection/);

    // The map: a credit in its corner while SondeHub data is on it, and nothing left behind.
    const sources = new Map<string, any>();
    const layers = new Set<string>();
    const map = { addSource: (id: string, s: any) => sources.set(id, { ...s, setData() {} }), getSource: (id: string) => sources.get(id), removeSource: (id: string) => sources.delete(id), addLayer: (l: any) => layers.add(l.id), getLayer: (id: string) => layers.has(id), removeLayer: (id: string) => layers.delete(id) };
    let data = [mine, aprs];
    let from: Partial<BalloonsReply['sources']> = {};
    globalThis.fetch = async () => new Response(JSON.stringify({ balloons: data, sources: from }));
    const h = page.feature.layers[0].make(map, 'balloons');
    assert.equal(await h.update(), 2);
    assert.match(sources.get('balloons-credit').attribution, /sondehub\.org.*by-sa\/2\.0/);
    data = [aprs];
    assert.equal(await h.update(), 1);
    assert.equal(sources.has('balloons-credit'), false);
    from = { aprs: 'unknown', aprsReason: 'APRS Internet is not connected', sondehub: 'off' };
    assert.deepEqual(await h.update(), { missing: 'APRS Internet is not connected' });
    data = [];
    await assert.rejects(h.update(), /APRS Internet is not connected/, 'never "none now"');
    from = { aprs: 'off', sondehub: 'off' };
    assert.match(await h.update(), /^Off\./);
    from = { aprs: 'on', sondehub: 'connected' };
    assert.equal(await h.update(), 0);
    assert.equal(sourceProblem({ aprs: 'on', sondehub: 'connected', sondehubGap: true }), GAP);
    data = [mine];
    const late = h.update();
    h.remove();
    await late;
    assert.deepEqual([sources.size, layers.size], [0, 0]);
  } finally { await vite.close(); }
});
