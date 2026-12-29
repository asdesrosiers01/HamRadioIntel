// Offline mode: is the network there, how old is each reply, and what happens when the network returns.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { boundsOf, countOf, covers, planOf, rangeOf, tilesOf } from '../shared/tiles.ts';
import { LIMITS, LOCAL, WEB, ageText, layerAge, routeKey, type Replies, type Reply } from '../shared/ages.ts';
import http from 'node:http';
import { assertPrivate, sleep, startServer, until, type Fixture, type TestServer } from './helpers.ts';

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
const { createPacks } = await import('../server/features/offline/packs.ts');

const servers: TestServer[] = [];
after(async () => { for (const s of servers) await s.stop(); await rm(folder, { recursive: true, force: true }); });

test('three different https hosts must fail before the program is offline', () => {
  const n = createNet();
  assert.deepEqual(n.state(), { state: 'unknown', lastOkAt: null });
  for (const h of ['a', 'b', 'a']) n.seen('https://' + h + '.test/x', false, null, 0);
  assert.equal(n.state().state, 'unknown');
  for (const u of ['https://127.0.0.1:1/', 'https://localhost/', 'http://plain.test/']) n.seen(u, false, null, 0);
  assert.equal(n.state().state, 'unknown', 'this computer and plain http do not count');
  n.seen('https://c.test/', false, null, MIN);
  assert.equal(n.state().state, 'offline');
});
test('two hosts are enough when nothing gets through for two minutes, one never is', () => {
  const n = createNet();
  for (let i = 0; i < 30; i++) n.seen('https://a.test/', false, null, i * MIN);
  assert.equal(n.state().state, 'unknown', 'one dead source');
  const two = createNet();
  two.seen('https://a.test/', false, null, 0);
  two.seen('https://b.test/', false, null, MIN);
  assert.equal(two.state().state, 'unknown');
  two.seen('https://a.test/', false, null, 2 * MIN);
  assert.equal(two.state().state, 'offline');
  const kept = createNet();
  kept.seen('https://a.test/', false, null, 0);
  kept.seen('https://c.test/', true, null, MIN);
  kept.seen('https://b.test/', false, null, 2 * MIN);
  assert.equal(kept.state().state, 'online', 'something got through');
  const slow = createNet();
  slow.seen('https://a.test/', false, null, 0);
  slow.seen('https://b.test/', false, null, 11 * MIN);
  assert.equal(slow.state().state, 'unknown', 'too far apart');
});
test('a name that cannot be looked up counts twice', () => {
  const gone = { cause: { code: 'ENOTFOUND' } };
  const n = createNet();
  n.seen('https://a.test/', false, gone, 0);
  n.seen('https://a.test/', false, gone, MIN);
  assert.equal(n.state().state, 'unknown');
  n.seen('https://a.test/', false, gone, 2 * MIN);
  assert.equal(n.state().state, 'offline', 'one host over two minutes');
  const two = createNet();
  two.seen('https://a.test/', false, gone, 0);
  two.seen('https://b.test/', false, null, 0);
  assert.equal(two.state().state, 'offline', 'two hosts at once');
});
test('a login page on plain http does not look like the Internet, and any https reply does', () => {
  const n = createNet();
  const seen: string[] = [];
  n.onChange((s, before) => { seen.push(before + '>' + s.state); });
  n.seen('https://a.test/', true, null, 100);
  for (const h of ['a', 'b', 'c']) n.seen('https://' + h + '.test/', false, null, 200);
  assert.deepEqual(n.state(), { state: 'offline', lastOkAt: 100 });
  n.seen('http://login.test/', true, null, 300);
  assert.deepEqual(n.state(), { state: 'offline', lastOkAt: 100 });
  n.seen('https://a.test/', true, null, 400);
  n.seen('https://b.test/', false, null, 401);
  n.seen('https://c.test/', false, null, 402);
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

/** Bytes as they are sent, which raw() would spoil. */
const fetchTile = (s: TestServer, p: string) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((done, fail) => {
  http.get(s.url(p), (r) => { const all: Buffer[] = []; r.on('data', (d) => all.push(d)); r.on('end', () => done({ status: r.statusCode!, headers: r.headers, body: Buffer.concat(all) })); }).on('error', fail);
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
  assert.deepEqual(await s.get('offline'), { net: { state: 'unknown', lastOkAt: null }, packs: [], job: null });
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

const PLANS: [lat: number, lon: number, km: number, tiles: number[], next: number][] = [
  [40, -90, 50, [2, 2, 4, 6, 20, 64, 210, 784], 2970],
  [40, -90, 100, [2, 2, 4, 16, 56, 196, 756], 2916],
  [40, -90, 200, [4, 6, 16, 64, 210, 784], 2970],
  [40, -90, 300, [4, 12, 36, 132, 462, 1722], 6642],
  [0, 0, 100, [4, 4, 4, 16, 36, 144, 484, 1764], 6724],
  [65, 25, 100, [2, 6, 16, 49, 169, 625], 2401],
  [70, 25, 200, [9, 20, 64, 256, 961], 3721],
  [-17, 179.9, 100, [4, 4, 4, 12, 36, 132, 506, 1936], 7569],
];
test('the tiles of an area', () => {
  for (const [lat, lon, radiusKm, tiles, next] of PLANS) {
    const p = planOf({ lat, lon, radiusKm });
    assert.deepEqual(p.ranges.map(countOf), tiles);
    assert.equal(countOf(rangeOf(p.area, p.planZoom + 1)), next);
    assert.equal(p.total, tiles.reduce((a, b) => a + b, 0));
    for (const r of p.ranges) {
      const list = tilesOf(r);
      assert.equal(new Set(list.map((t) => t.x + ',' + t.y)).size, countOf(r), 'each once');
      assert.ok(list.every((t) => covers(p.area, r.z, t.x, t.y)));
    }
  }
  const { area } = planOf({ lat: 40, lon: -90, radiusKm: 100 });
  assert.deepEqual([6, 7, 12].map((z) => rangeOf(area, z)), [{ z: 6, x0: 15, n: 2, y0: 24, y1: 24 }, { z: 7, x0: 31, n: 2, y0: 48, y1: 48 }, { z: 12, x0: 1010, n: 28, y0: 1537, y1: 1563 }]);
  assert.deepEqual([covers(area, 12, 1009, 1540), covers(area, 12, 1037, 1563), covers(area, 12, 1038, 1563), covers(area, 12, 1020, 1564)], [false, true, false, false]);
  assert.deepEqual(planOf({ lat: 40.04, lon: -90.04, radiusKm: 100 }), planOf({ lat: 40, lon: -90, radiusKm: 100 }));
  for (const lat of [0, 20, 40, 60, 70, 80, -80]) for (const radiusKm of [50, 100, 200, 300]) assert.ok(planOf({ lat, lon: 10, radiusKm }).planZoom >= 8, lat + ' ' + radiusKm);
});
test('an area across the 180th meridian has two boxes that hold every tile', () => {
  const { area, ranges } = planOf({ lat: -17, lon: 179.9, radiusKm: 100 });
  const boxes = boundsOf(area);
  assert.equal(boxes.length, 2);
  for (const [w, s, e, n] of boxes) assert.ok(w >= -180 && e <= 180 && w < e && s < n);
  for (const r of ranges) for (const t of tilesOf(r)) {
    const [w, e] = [(t.x / 2 ** r.z) * 360 - 180, ((t.x + 1) / 2 ** r.z) * 360 - 180];
    assert.ok(boxes.some((b) => w <= b[2] && e >= b[0]), r.z + '/' + t.x);
  }
  assert.equal(boundsOf({ lat: 40, lon: -90, radiusKm: 100 }).length, 1);
});

const VECTOR = 'application/vnd.mapbox-vector-tile';
type Reply2 = { status?: number; type?: string; length?: number; body?: string; after?: string } | 'fail';
/** A stand-in for OpenFreeMap. tile decides what each tile request gets. */
async function maps(tile: (z: number, x: number, y: number, nth: number) => Reply2 = () => ({})) {
  const seen = { urls: [] as string[], agents: new Set<string>(), redirects: new Set<unknown>(), open: 0, most: 0, pauses: [] as number[], changes: 0 };
  const usual = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.urls.push(url);
    seen.agents.add((init.headers as Record<string, string>)['User-Agent']);
    seen.redirects.add(init.redirect);
    seen.most = Math.max(seen.most, ++seen.open);
    try {
      await new Promise((r) => setImmediate(r));
      init.signal?.throwIfAborted();
      if (url.endsWith('/planet')) return new Response(JSON.stringify({ tiles: ['https://tiles.openfreemap.org/planet/20261220_080001_pt/{z}/{x}/{y}.pbf'] }));
      const [z, x, y] = /\/(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(url)!.slice(1).map(Number);
      const r = tile(z, x, y, seen.urls.length);
      if (r === 'fail') throw new TypeError('fetch failed');
      const headers: Record<string, string> = { 'content-type': r.type ?? VECTOR };
      if (r.length) headers['content-length'] = String(r.length);
      if (r.after) headers['retry-after'] = r.after;
      return new Response(r.status === 204 ? null : r.body ?? 'tile ' + z + '/' + x + '/' + y, { status: r.status ?? 200, headers });
    } finally { seen.open--; }
  }) as typeof fetch;
  const dir = await mkdtemp(path.join(folder, 'maps-'));
  const p = createPacks({ dir, changed: () => { seen.changes++; }, pause: async (ms) => { seen.pauses.push(ms); } });
  return { p, seen, dir, end: () => { globalThis.fetch = usual; }, save: async (q: object = {}) => { await p.start({ name: 'Test', lat: 40, lon: -90, radiusKm: 50, ...q }); await p.idle(); return p.job()!; } };
}
const refused = (status: number) => (e: any) => e.status === status;

test('an area is saved whole, within the limits of the source', async () => {
  const m = await maps((z, x) => (z === 6 && x === 16 ? { status: 204 } : { length: 1000 }));
  const j = await m.save({ lat: 40.0321, lon: -90.0123 });
  assert.deepEqual([j.state, j.done, j.planned, j.error, j.note], ['done', 1092, 1092, undefined, undefined]);
  const [p] = m.p.packs();
  assert.deepEqual([p.lat, p.lon, p.maxZoom, p.planZoom, p.tiles, p.version], [40, -90, 13, 13, 1092, '20261220_080001_pt']);
  assert.ok(p.bytes >= 1091000 && p.bytes < 1092000, 'bytes as sent: ' + p.bytes);
  assert.ok(m.seen.most <= 4, 'at once: ' + m.seen.most);
  assert.equal(m.seen.urls.length, 1093);
  assert.match([...m.seen.agents].join(), /^HamRadioIntel\/[\d.]+ \([^)]*\)$/);
  assert.deepEqual([...m.seen.redirects], ['error']);
  assert.doesNotMatch(await readFile(path.join(m.dir, p.id, 'pack.json'), 'utf8') + JSON.stringify(m.p.packs()), /0321|0123/);
  assert.equal(gunzipSync((await m.p.tile(p.id, '6', '15', '24'))!).toString(), 'tile 6/15/24');
  assert.equal((await m.p.tile(p.id, '6', '16', '24'))!.length, 0, 'the map has nothing there');
  for (const [id, z, x, y] of [[p.id, '6', '17', '24'], [p.id, '14', '1', '1'], [p.id, '5', '7', '12'], ['../../config', '6', '15', '24'], ['deadbeef', '6', '15', '24'], [p.id, '6', '..', '24'], [p.id, '6', '15.0', '24'], [p.id, '6', '-1', '24']]) assert.equal(await m.p.tile(id, z, x, y), null, z + '/' + x + '/' + y);

  const again = createPacks({ dir: m.dir });
  await again.load();
  assert.deepEqual(again.packs(), m.p.packs(), 'also after a restart');
  await m.p.remove(p.id);
  assert.deepEqual([m.p.packs(), m.p.job(), await readdir(m.dir)], [[], null, []]);
  await assert.rejects(m.p.remove(p.id), refused(404));
  m.end();
});
test('bad input is refused before anything is asked for', async () => {
  const m = await maps();
  for (const q of [{ radiusKm: 75 }, { lat: 85 }, { lat: '40' }, { lon: 181 }, { lat: NaN }, { name: 'x'.repeat(41) }, { name: ' ' }, { name: 'a' + String.fromCharCode(10) + 'b' }]) await assert.rejects(m.save(q), refused(400), JSON.stringify(q));
  await assert.rejects(m.save({ replace: '../..' }), refused(404));
  await assert.rejects(m.p.cancel(), refused(409));
  assert.deepEqual([m.seen.urls, await readdir(m.dir)], [[], []]);
  m.end();
});
test('at 45 MB the unfinished zoom is thrown away and the rest is kept', async () => {
  const m = await maps((z) => ({ length: z >= 12 ? 100_000 : 20_000 }));
  const j = await m.save({ radiusKm: 100 });
  const [p] = m.p.packs();
  // 276 tiles of 20 kB come to 5.52 MB. All 756 of zoom 12 would need 75.6 MB more.
  assert.deepEqual([j.state, p.maxZoom, p.planZoom, p.tiles], ['done', 11, 12, 276]);
  assert.match(j.note!, /less detail/);
  assert.ok(p.bytes > 5_520_000 + 7_500_000 && p.bytes < 20_000_000, 'given up early, and counted: ' + p.bytes);
  assert.deepEqual((await readdir(path.join(m.dir, p.id))).sort(), ['10', '11', '6', '7', '8', '9', 'pack.json']);
  assert.equal(await m.p.tile(p.id, '12', '1010', '1537'), null);
  m.end();

  const close = await maps((z) => ({ length: z >= 12 ? 65_000 : 20_000 }));
  await close.save({ radiusKm: 100 });
  // 5.52 + 756 x 0.065 = 54.7 MB, which is not hopeless, so it runs into the hard limit.
  const b = close.p.packs()[0].bytes;
  assert.ok(b >= 45_000_000 && b < 45_300_000, String(b));
  close.end();
});
test('small tiles do not end a large area early, and a dense one can fail', async () => {
  const m = await maps((z) => ({ length: z === 10 ? 22_700 : z === 11 ? 7_000 : 60_000 }));
  // 184 x 60 kB + 462 x 22.7 kB + 1,722 x 7 kB = 33.6 MB
  const j = await m.save({ radiusKm: 300 });
  assert.deepEqual([j.state, m.p.packs()[0].maxZoom, j.note], ['done', 11, undefined]);
  m.end();
  const dense = await maps(() => ({ length: 5_000_000 }));
  const f = await dense.save({ radiusKm: 300 });
  assert.equal(f.state, 'failed');
  assert.match(f.error!, /smaller radius/);
  assert.deepEqual(await readdir(dense.dir), []);
  dense.end();
});
test('repeated requests count, and never pass the limit', async () => {
  // Every tile fails once, so 2,456 tiles would need 4,912 requests.
  const once = new Set<string>();
  const m = await maps((z, x, y) => { const k = [z, x, y].join(); if (once.has(k)) return {}; once.add(k); return { status: 503 }; });
  const j = await m.save({ lat: 0, lon: 0, radiusKm: 100 });
  assert.equal(m.seen.urls.length, 2990);
  assert.deepEqual([j.state, m.p.packs()[0].maxZoom], ['done', 12]);
  m.end();
});
test('faults: tried twice more, then ended; what is whole is kept', async () => {
  const cases: [name: string, tile: Parameters<typeof maps>[0], requests: number | null, state: string, says: RegExp][] = [
    ['403', () => ({ status: 403 }), null, 'failed', /403/],
    ['503', (z) => (z === 7 ? { status: 503 } : {}), null, 'failed', /503/],
    ['no network', () => 'fail', null, 'failed', /fetch failed/],
    ['a web page', () => ({ type: 'text/html' }), null, 'failed', /not a map tile/],
    ['nothing there', () => ({ status: 404 }), null, 'failed', /no map/],
    ['late fault', (z) => (z === 10 ? { status: 500 } : {}), null, 'done', /HTTP 500/],
  ];
  for (const [name, tile, , state, says] of cases) {
    const m = await maps(tile);
    const j = await m.save();
    assert.equal(j.state, state, name);
    assert.match(j.error ?? j.note ?? '', says, name);
    assert.equal((await readdir(m.dir)).length, state === 'done' ? 1 : 0, name + ': folder');
    if (name === '403') assert.ok(m.seen.urls.length <= 5, 'at most the four that were open');
    if (name === '503') assert.ok(m.seen.pauses.includes(2000) && m.seen.pauses.includes(10000));
    if (state === 'done') assert.equal(m.p.packs()[0].maxZoom, 9);
    m.end();
  }
});
test('a pause the source asks for is kept once', async () => {
  let first = true;
  const short = await maps((z) => (z === 8 && first ? { status: 429, after: '30' } : {}));
  const usual = globalThis.fetch;
  globalThis.fetch = (async (u: string, i: RequestInit) => { const r = await usual(u, i); if (r.status === 429) setImmediate(() => { first = false; }); return r; }) as typeof fetch;
  const j = await short.save();
  assert.equal(j.state, 'done');
  assert.equal(j.note, undefined);
  assert.ok(short.seen.pauses.includes(30000));
  short.end();
  for (const after of ['3600', undefined]) {
    const m = await maps(() => ({ status: 429, after }));
    assert.match((await m.save()).error!, /pause/);
    m.end();
  }
  const twice = await maps(() => ({ status: 429, after: '1' }));
  assert.match((await twice.save()).error!, /pause/);
  twice.end();
});
test('an update replaces the old copy only if it is as good', async () => {
  let bad = false;
  const m = await maps((z) => (bad && z === 9 ? { status: 500 } : {}));
  await m.save();
  const [old] = m.p.packs();
  bad = true;
  const j = await m.save({ replace: old.id });
  assert.equal(j.state, 'failed');
  assert.match(j.error!, /old one was kept/);
  assert.deepEqual([m.p.packs(), await readdir(m.dir)], [[old], [old.id]]);
  assert.ok(await m.p.tile(old.id, '13', String(rangeOf(old, 13).x0), String(rangeOf(old, 13).y0)));
  bad = false;
  await m.save({ replace: old.id });
  assert.equal(m.p.packs().length, 1);
  assert.notEqual(m.p.packs()[0].id, old.id);
  assert.deepEqual(await readdir(m.dir), [m.p.packs()[0].id]);
  m.end();
});
test('one download at a time, four areas, and cancel leaves nothing', async () => {
  const m = await maps();
  await m.p.start({ name: 'One', lat: 40, lon: -90, radiusKm: 50 });
  await assert.rejects(m.save(), refused(409));
  await m.p.cancel();
  assert.deepEqual([m.p.job(), m.p.packs(), await readdir(m.dir)], [null, [], []]);
  for (let i = 0; i < 4; i++) await m.save({ lat: 80, radiusKm: 50 });
  await assert.rejects(m.save(), refused(409));
  await m.save({ replace: m.p.packs()[0].id });
  assert.equal(m.p.packs().length, 4, 'an update still works');
  m.end();
});
test('a start clears cut-off downloads only, and asks for nothing', async () => {
  const m = await maps();
  await m.save({ lat: 80 });
  const good = m.p.packs()[0].id;
  for (const d of ['aaaaaaaa', 'bbbbbbbb', 'notes']) await mkdir(path.join(m.dir, d, '6'), { recursive: true });
  await writeFile(path.join(m.dir, 'bbbbbbbb', 'pack.json'), '{"id":');
  m.seen.urls.length = 0;
  const print = console.error;
  const said: string[] = [];
  console.error = (s: string) => { said.push(s); };
  const p = createPacks({ dir: m.dir });
  try { await p.load(); } finally { console.error = print; }
  assert.deepEqual(p.packs().map((x) => x.id), [good]);
  assert.deepEqual((await readdir(m.dir)).sort(), [good, 'bbbbbbbb', 'notes'].sort());
  assert.match(said.join(), /bbbbbbbb is damaged/);
  assert.deepEqual(m.seen.urls, []);
  m.end();
});
test('over the network of the page: save, read a tile, and nothing is fetched without the button', async () => {
  const at = 'https://tiles.openfreemap.org/planet';
  const s = await startServer({ fixtures: [{ match: '/planet/x/', type: VECTOR, body: 'A TILE' }, { match: at, body: { tiles: [at + '/x/{z}/{x}/{y}.pbf'] } }, quakes] });
  servers.push(s);
  await s.live();
  await s.get('quakes');
  await s.send('settings/offline', 'PUT', { hideOld: false });
  assert.deepEqual((await s.requests()).filter((u) => u.includes('openfreemap')), []);
  assert.equal((await s.raw('POST', 'offline/packs', { 'Content-Type': 'application/json' }, '{}')).status, 403, 'another page cannot start one');
  assert.equal((await s.send('offline/packs', 'POST', { name: 'Home', lat: 80, lon: -97.8765, radiusKm: 50 })).status, 200);
  await until('saved', async () => (await s.get('offline')).job.state === 'done');
  const { packs: [p] } = await s.get('offline');
  const r = rangeOf(p, 6);
  const t = await fetchTile(s, 'offline/tiles/' + p.id + '/6/' + r.x0 + '/' + r.y0);
  assert.deepEqual([t.status, t.headers['content-type'], t.headers['content-encoding'], gunzipSync(t.body).toString()], [200, VECTOR, 'gzip', 'A TILE']);
  assert.equal((await s.raw('GET', 'offline/tiles/' + p.id + '/6/0/0')).status, 404);
  assert.equal((await s.raw('GET', 'offline/tiles/..%2f..%2fconfig/6/0/0')).status, 404);
  await assertPrivate(s);
  assert.ok((await s.requests()).every((u) => !u.includes('N0CALL') || !u.includes('openfreemap')));
  assert.equal((await s.send('offline/packs/' + p.id + '/delete', 'POST')).status, 200);
  assert.deepEqual((await s.get('offline')).packs, []);
});

test('without the Internet a picture map gives way to what is stored, and the choice stays', async () => {
  const { effectiveBase } = await import('../src/features/offline/savedMap.ts');
  const pack = { id: 'x' } as any;
  const at = (base: any, state: any, packs: any[] = [], wall = false) => effectiveBase({ base, wall, net: state && { state, lastOkAt: null }, packs });
  for (const b of ['streets', 'earth']) assert.deepEqual([at(b, 'offline', [pack]), at(b, 'offline'), at(b, 'online', [pack]), at(b, 'unknown', [pack]), at(b, null)], ['saved', 'dark', b, b, b]);
  assert.deepEqual([at('dark', 'offline', [pack]), at('saved', 'online', [pack]), at('saved', 'offline')], ['dark', 'saved', 'saved']);
  assert.deepEqual([at('streets', 'online', [pack], true), at('streets', 'offline', [pack], true)], ['earth', 'dark']);
});
