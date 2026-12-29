// Offline mode: is the network there, how old is each reply, and what happens when the network returns.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { LIMITS, LOCAL, WEB, ageText, layerAge, routeKey, type Replies, type Reply } from '../shared/ages.ts';
import { sleep, startServer, type Fixture, type TestServer } from './helpers.ts';

const folder = await mkdtemp(path.join(os.tmpdir(), 'hri-off-'));
process.env.HRI_DATA_DIR = folder;
// The clock and the network of this process. The server code is loaded after they are in place.
const real = Date.now;
let shift = 0;
Date.now = () => real() + shift;
const MIN = 60000;
const later = (minutes: number) => { shift += minutes * MIN; };
type Answer = { match: string; status?: number; body?: unknown; headers?: Record<string, string>; down?: boolean };
let answers: Answer[] = [];
let asked: string[] = [];
globalThis.fetch = (async (url: string) => {
  asked.push(url);
  const a = answers.find((x) => url.includes(x.match));
  if (!a || a.down) throw new TypeError('fetch failed');
  return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body ?? []), { status: a.status ?? 200, headers: a.headers });
}) as typeof fetch;
const { json, memo } = await import('../server/cache.ts');
const { createNet, net } = await import('../server/core/net.ts');
const { collect, note, staleHeader } = await import('../server/core/provenance.ts');
const space = await import('../server/feeds/space.ts');

const servers: TestServer[] = [];
after(async () => { for (const s of servers) await s.stop(); await rm(folder, { recursive: true, force: true }); });

test('three different https hosts must fail within ten minutes before the program is offline', () => {
  const n = createNet();
  assert.deepEqual(n.state(), { state: 'unknown', lastOkAt: null });
  for (const h of ['a', 'b', 'a']) n.seen('https://' + h + '.test/x', false, 0);
  assert.equal(n.state().state, 'unknown');
  for (const u of ['https://127.0.0.1:1/', 'https://localhost/', 'http://plain.test/']) n.seen(u, false, 0);
  assert.equal(n.state().state, 'unknown', 'this computer and plain http do not count');
  n.seen('https://c.test/', false, 9 * MIN);
  assert.equal(n.state().state, 'offline');

  const slow = createNet();
  slow.seen('https://a.test/', false, 0);
  slow.seen('https://b.test/', false, 6 * MIN);
  slow.seen('https://c.test/', false, 11 * MIN);
  assert.equal(slow.state().state, 'unknown');
});
test('a login page on plain http does not look like the Internet, and any https reply does', () => {
  const n = createNet();
  const seen: string[] = [];
  n.onChange((s, before) => { seen.push(before + '>' + s.state); });
  n.seen('https://a.test/', true, 100);
  for (const h of ['a', 'b', 'c']) n.seen('https://' + h + '.test/', false, 200);
  assert.deepEqual(n.state(), { state: 'offline', lastOkAt: 100 });
  n.seen('http://login.test/', true, 300);
  assert.deepEqual(n.state(), { state: 'offline', lastOkAt: 100 });
  n.seen('https://a.test/', true, 400);
  n.seen('https://b.test/', false, 401);
  n.seen('https://c.test/', false, 402);
  assert.deepEqual(n.state(), { state: 'online', lastOkAt: 400 }, 'earlier failures are forgotten');
  assert.deepEqual(seen, ['unknown>online', 'online>offline', 'offline>online']);
});

test('requests that share one stored result all learn which old copies went into it', async () => {
  let made = 0;
  const make = () => memo('shared', 60, async () => { made++; await sleep(5); note('Old feed', 1000); note('Old feed', 500); note('Other', 0); return 7; });
  const both = await Promise.all([collect(make), collect(make)]);
  both.push(await collect(make));
  assert.equal(made, 1);
  for (const r of both) { assert.equal(r.value, 7); assert.deepEqual([...r.stale], [['Old feed', 500], ['Other', 0]]); }
  const outer = await collect(() => memo('outer', 60, make));
  assert.equal(outer.stale.get('Old feed'), 500, 'also through a second stored result');
  note('Nobody asks', 1);
});
test('a result made from an old copy is made again after five minutes, a good one keeps its time', async () => {
  let made = 0;
  const bad = () => memo('bad', 86400, async () => { made++; note('x', 1); });
  let fine = 0;
  const good = () => memo('good', 86400, async () => { fine++; });
  await bad(); await good();
  later(4); await bad(); await good();
  assert.deepEqual([made, fine], [1, 1]);
  later(2); await bad(); await good();
  assert.deepEqual([made, fine], [2, 1]);
});
test('the header holds plain characters only and is still JSON', () => {
  const name = 'M' + String.fromCharCode(252) + 'nchen 50% "x"';
  const h = staleHeader(new Map([[name, 5], ['b', 0]]));
  assert.match(h, /^[ -~]+$/);
  assert.deepEqual(JSON.parse(h), [[name, 5], ['b', 0]]);
});

test('when the network returns, only waits caused by the network end, and results made from old copies go', async () => {
  const [a, b, c, busy] = ['a', 'b', 'c', 'busy'].map((h) => 'https://' + h + '.example/list');
  const get = (u: string) => json(u, { feed: u, ttl: 60 }).then(() => 'ok', () => 'error');
  let made = 0;
  const long = () => memo('long', 86400, async () => { made++; return json(a, { feed: 'A', ttl: 60 }); });
  answers = [a, b, c].map((match) => ({ match, body: [] }));
  await Promise.all([a, b, c].map(get));
  later(2);
  answers = [{ match: busy, status: 429, headers: { 'retry-after': '1800' } }];
  await get(busy);
  assert.deepEqual([...(await collect(long)).stale.keys()], ['A']);
  await Promise.all([b, c].map(get));
  assert.equal(net.state().state, 'offline');
  asked = [];
  await get(a);
  assert.deepEqual(asked, [], 'not asked again within a minute');

  answers = [a, b, c, busy, 'd.example'].map((match) => ({ match, body: [] }));
  await get('https://d.example/');
  assert.equal(net.state().state, 'online');
  asked = [];
  assert.equal((await collect(long)).stale.size, 0);
  await get(busy);
  assert.equal(made, 2);
  assert.deepEqual(asked, [a], 'the wait set by the busy source stays');
});
test('a stored result that was being made while the network returned is not kept if it used old copies', async () => {
  answers = [];
  for (const h of ['e', 'f', 'g']) await json('https://' + h + '.example/', { feed: h, ttl: 1 }).catch(() => {});
  assert.equal(net.state().state, 'offline');
  let made = 0;
  let go = () => {};
  const slow = () => memo('slow', 86400, async () => { made++; note('old', 1); if (made === 1) await new Promise<void>((r) => { go = r; }); });
  const first = slow();
  answers = [{ match: 'h.example', body: [] }];
  await json('https://h.example/', { feed: 'h', ttl: 1 });
  go();
  await first;
  await slow();
  assert.equal(made, 2);
});

test('a prediction does not use a flare older than an hour or a storm older than six', async () => {
  const drap: Answer = { match: 'drap_global', body: 'Valid At : now\n' + Array.from({ length: 12 }, (_, i) => ' ' + (i * 2) + ' | 5 5 5').join('\n') };
  const kp: Answer = { match: 'planetary-k-index', body: [{ time_tag: '2026-01-01T00:00:00', Kp: 8 }] };
  const flux: Answer = { match: '10cm-flux', body: [{ flux: 150 }] };
  answers = [drap, kp, flux];
  const now = await space.ionosphere();
  assert.ok(now.drap);
  assert.equal(now.kp, 8);
  answers = [];
  later(59);
  assert.ok((await space.ionosphere()).drap, 'after 59 minutes');
  later(6);
  const old = await space.ionosphere();
  assert.equal(old.drap, null, 'after 65 minutes');
  assert.equal(old.kp, 8);
  assert.equal(old.ssn, now.ssn);
  assert.equal((await collect(space.drap)).stale.size, 1, 'the layer itself still has it');
  later(5 * 60);
  const late = await space.ionosphere();
  assert.deepEqual([late.kp, late.kpHistory, late.ssn], [2, [], now.ssn]);
  assert.equal((await space.solar()).kp, 8);
  shift = 0;
});

const flux: Fixture = { match: '10cm-flux', body: [{ flux: 150 }] };
const quakes: Fixture = { match: 'earthquake.usgs', body: { type: 'FeatureCollection', features: [] } };
test('each reply names the old copies in it, also after a restart without a network', async () => {
  const clock = path.join(folder, 'clock');
  await writeFile(clock, '0');
  const env = { NODE_OPTIONS: '--import=' + pathToFileURL(path.resolve('test/clock.ts')).href, HRI_TEST_CLOCK: clock };
  let s = await startServer({ env, fixtures: [flux, quakes] });
  const stale = async (p: string) => { const r = await s.raw('GET', p); assert.equal(r.status, 200, r.body); return new Map<string, number>(JSON.parse(String(r.headers['x-hri-stale']))); };
  const from = real();
  assert.deepEqual(await s.get('offline'), { net: { state: 'unknown', lastOkAt: null } });
  assert.equal((await stale('quakes')).size, 0);
  assert.equal((await stale('solar')).size, 0);
  assert.equal((await s.get('offline')).net.state, 'online');
  await writeFile(clock, String(3 * 3600000));
  await s.setFixtures([quakes]);
  await sleep(20);
  const old = await stale('solar');
  assert.deepEqual([...old.keys()], ['NOAA 10.7 cm flux'], 'only the source that failed');
  assert.ok(Math.abs(old.get('NOAA 10.7 cm flux')! - from) < 30000);
  assert.equal((await stale('quakes')).size, 0);
  await s.stop(true);
  s = await startServer({ env, dir: s.dir, fixtures: [] });
  servers.push(s);
  await writeFile(clock, String(5 * 3600000));
  await sleep(20);
  const after = await stale('quakes');
  assert.ok(Math.abs(after.get([...after.keys()][0])! - from - 3 * 3600000) < 30000, 'the true age survives');
  // Set back, the clock makes the age unknown.
  await writeFile(clock, String(-24 * 3600000));
  await sleep(20);
  assert.deepEqual([...(await stale('quakes')).values()], [0]);
});

const NOW = 1_800_000_000_000;
const H = 60 * MIN;
/** Replies the page had, by address: how long ago each old copy was fetched. */
const heard = (o: Record<string, Partial<Reply> | Record<string, number>>): Replies => new Map(Object.entries(o).map(([k, v]) =>
  [k, 'failed' in v || 'at' in v ? { at: NOW, stale: [], failed: false, ...v } as Reply : { at: NOW, failed: false, stale: Object.entries(v as Record<string, number>).map(([f, ms]) => [f, ms === Infinity ? 0 : NOW - ms]) } as Reply]));
test('ages in words', () => {
  const say = (ms: number) => ageText(NOW - ms, NOW);
  assert.equal(ageText(0, NOW), 'age unknown');
  assert.deepEqual([20000, MIN, 89 * MIN, 90 * MIN, 47 * H, 48 * H].map(say), ['under 1 min', '1 min', '89 min', '2 h', '47 h', '2 days']);
});
test('moving the map adds no addresses, and air quality is not aircraft', () => {
  assert.equal(new Set(Array.from({ length: 100 }, (_, i) => routeKey('aircraft?lat=' + i + '&lon=1'))).size, 1);
  assert.notEqual(routeKey('spots/psk?who=mine'), routeKey('spots/psk?who=area'));
  assert.equal(layerAge('air', heard({ air: { x: 9 * H }, aircraft: {} }), NOW), null);
});
test('a layer is old, then too old', () => {
  const dx = (ms: number) => layerAge('dx', heard({ dx: { 'DX Summit cluster': ms } }), NOW);
  assert.equal(dx(59 * MIN)!.over, false);
  assert.equal(dx(61 * MIN)!.over, true);
  assert.equal(dx(Infinity)!.over, true, 'an unknown age is too old where there is a limit');
  assert.equal(layerAge('dx', heard({ dx: {} }), NOW), null);
  assert.equal(layerAge('dx', heard({}), NOW), null);
  const far = layerAge('repeaters', heard({ repeaters: { x: 400 * 24 * H } }), NOW)!;
  assert.equal(far.over, false, 'no limit');
  assert.equal(layerAge('repeaters', heard({ repeaters: { x: Infinity } }), NOW)!.over, false);
});
test('one fresh source keeps a layer, marked as partly old', () => {
  const r = layerAge('mine', heard({ 'spots/psk?who=mine': { 'PSK Reporter': 30 * H }, 'spots/wspr?who=mine': {} }), NOW)!;
  assert.deepEqual([r.partly, r.over, r.at], [true, false, NOW - 30 * H]);
  const both = layerAge('mine', heard({ 'spots/psk?who=mine': { a: 30 * H }, 'spots/wspr?who=mine': { b: 25 * H } }), NOW)!;
  assert.deepEqual([both.partly, both.over], [false, true]);
});
test('a dead side source does not age the HF map', () => {
  const [flux, ionosondes] = LIMITS.prop.feeds!;
  assert.equal(layerAge('prop', heard({ 'prop/grid': { 'N0NBH / hamqsl.com': 240 * H } }), NOW), null);
  assert.equal(layerAge('prop', heard({ 'prop/grid': { [flux]: 240 * H } }), NOW), null);
  assert.equal(layerAge('prop', heard({ 'prop/grid': { [flux]: 240 * H, [ionosondes]: 7 * H } }), NOW)!.over, true);
  assert.equal(layerAge('prop', heard({ 'prop/grid': { [flux]: 240 * H, [ionosondes]: 5 * H } }), NOW)!.over, false);
});
test('what the page itself could not refresh grows old too', () => {
  assert.deepEqual(layerAge('air', heard({ aircraft: { at: NOW - 2 * MIN, failed: true } }), NOW), { at: NOW - 2 * MIN, over: false, partly: false });
  assert.equal(layerAge('air', heard({ aircraft: { at: NOW - 7 * MIN, failed: true } }), NOW)!.over, true);
  assert.equal(layerAge('air', heard({ aircraft: { at: null, failed: true } }), NOW), null, 'nothing was ever drawn');
  assert.equal(layerAge('drap', heard({ drap: { at: NOW - 2 * H, failed: false } }), NOW)!.over, true, 'not asked for two hours');
});
test('every source named in the table exists', async () => {
  const code = (await Promise.all(['server/feeds/space.ts', 'server/feeds/world.ts', 'server/feeds/spots.ts', 'server/features/hazards/lightning.ts'].map((f) => readFile(f, 'utf8')))).join();
  for (const r of Object.values(LIMITS)) for (const f of r.feeds ?? []) assert.ok(code.includes("feed: '" + f + "'"), f);
  for (const id of WEB) assert.ok(LIMITS[id], id);
  for (const id of LOCAL) assert.ok(!LIMITS[id], id);
});
