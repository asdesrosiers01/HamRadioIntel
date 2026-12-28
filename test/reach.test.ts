// Reference values come from a separately written program; see ITU-R P.526-16, P.2108-2 and P.372-18.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { PNG } from 'pngjs';
import { bothWays, cleanList, coversBand, edgeLoss, freeSpace, margins, surroundingsLoss, terrainLoss, weakestFm, wordFor, type Profile, type ReachDetail, type ReachReply } from '../shared/reach.ts';
import { block } from '../server/features/reach/terrain.ts';
import { assertPrivate, startServer, STATION, type Fixture, type StartOptions, type TestServer } from './helpers.ts';

const close = (a: number, b: number, by = 0.01, what = '') => assert.ok(Math.abs(a - b) <= by, what + ' ' + a + ' is not ' + b);
const path = (km: number, h: (x: number) => number): Profile => { const x = Array.from({ length: km * 10 + 1 }, (_, i) => i / 10); return { km: x, m: x.map(h) }; };
const hill = path(20, (x) => 100 + 120 * Math.exp(-((x - 8) ** 2)));

test('terrain loss', () => {
  const flat = path(20, () => 100);
  const table: [string, Profile, number, number, number, number[]][] = [
    ['hill', hill, 10, 30, 146.94, [26.863, 26.771, 0.387, 0.479]], ['hill 70 cm', hill, 10, 30, 446.5, [31.587, 31.587, 0, 0]],
    ['flat', flat, 10, 30, 146.94, [21.708, 10.153, 10.153, 21.708]], ['flat 70 cm', flat, 10, 30, 446.5, [13.745, 8.209, 8.209, 13.745]],
    ['flat 50 km', path(50, () => 0), 10, 30, 146.94, [37.513, 15.545, 15.545, 37.513]], ['cliff', path(20, (x) => (x === 20 ? 400 : 100)), 10, 20, 146.94, [0.296, 0.296, 0, 0]],
  ];
  for (const [name, p, a, b, mhz, want] of table) { const r = terrainLoss(p, a, b, mhz); [r.total, r.real, r.smooth, r.sphere].forEach((x, i) => close(x, want[i], 0.01, name + ' part ' + i)); }
  close(terrainLoss({ km: hill.km, m: [...hill.m].reverse() }, 30, 10, 146.94).total, 26.863, 0.01, 'the same loss the other way');
});
test('the parts of the budget', () => {
  close(freeSpace(146.94, 20), 101.813); close(edgeLoss(0), 6.033); close(edgeLoss(1), 13.926); assert.equal(edgeLoss(-0.78), 0);
  close(weakestFm(146, 'residential'), -113.168); close(weakestFm(146, 'rural'), -117.476); close(weakestFm(446, 'city'), -121.208);
  for (const [kind, v, u] of [['suburban', 6.242, 9.839], ['trees', 11.641, 16.22], ['open', 3.687, 4.354]] as const) { close(surroundingsLoss(6, kind, 146).loss, v, 0.01, kind); close(surroundingsLoss(6, kind, 446).loss, u, 0.01, kind); }
  assert.deepEqual(surroundingsLoss(12, 'suburban', 146), { height: 12, loss: 0 });
  const loss = freeSpace(146.94, 20) + terrainLoss(hill, 10, 30, 146.94).total;
  close(loss, 128.676);
  const m = margins(loss, 146.94, 146.94, { watts: 50, gainDbi: 6.5, lossDb: 2 }, 'suburban');
  close(m.hear, 39.081, 0.05); close(m.work, 41.345, 0.05);
});
test('both directions together', () => {
  for (const [hear, work, p] of [[0, 0, 0.398], [12, 12, 0.747], [15, 3, 0.581], [-15, -15, 0.078]]) close(bothWays([{ weight: 1, hear, work }]), p, 0.001);
  assert.deepEqual([wordFor(0.9, false), wordFor(0.9, true), wordFor(0.3, false), wordFor(0.1, false), wordFor(NaN, false)], ['should', 'may', 'may', 'unlikely', 'none']);
});
test('"12m" is not 2 m', () => {
  assert.deepEqual([coversBand('12m', '2m'), coversBand('2m / 70cm', '2m'), coversBand('2m / 70cm', '70cm'), coversBand('160m-10m', '2m'), coversBand('VHF', '2m')], [false, true, true, false, true]);
});

const rec = (o: object) => ({ id: 1, callsign: 'N0CALL', latitude: 41.1234, longitude: -97.1234, frequency: 146940000, offset: -600000, mode: 'FM', operational: 1, encode: '100.0', city: 'Testville', restriction: '', ...o });
const all = () => true;
test('sorting out the list', () => {
  const r = cleanList([rec({}), rec({ id: 2, operational: 0 }), rec({ id: 3, offset: 0 }), rec({ id: 4, offset: 600e6 }), rec({ id: 5, mode: 'ATV' }), rec({ id: 6, frequency: 28e6 }), null, rec({ id: 7, latitude: '41' })], all, false);
  assert.deepEqual([r.list.map((x) => x.id), r.skipped], [['1'], { offAir: 1, noOffset: 2, otherMode: 1, duplicate: 0 }]);
  assert.equal(cleanList([rec({ operational: 0 })], all, true).list[0].up, false);
  assert.equal(cleanList([rec({ city: '<b>Town</b><script>', restriction: 'CLOSED' })], all, false).list[0].city, 'Town');
});
test('the same repeater listed twice is one row, another mode is not', () => {
  const r = cleanList([rec({}), rec({ id: 2, callsign: 'N0CALL/R', latitude: 41.12, longitude: -97.12 }), rec({ id: 3, mode: 'DMR' })], all, false);
  assert.deepEqual(r.list.map((x) => [x.id, x.also]).sort(), [['1', ['N0CALL/R']], ['3', []]]);
});
test('a point that is probably not the site is not calculated', () => {
  const many = Array.from({ length: 5 }, (_, i) => rec({ id: i, callsign: 'N' + i + 'CALL', frequency: 146e6 + i * 20000 + 640000 }));
  assert.ok(cleanList(many, all, false).list.every((x) => x.place === 'none'));
  const place = (latitude: number, longitude: number) => cleanList([rec({ latitude, longitude })], all, false).list[0].place;
  assert.deepEqual([place(41.1, -97), place(41.12, -97.1), place(41.12, -97.123)], ['none', 'rough', 'good']);
});

test('the tiles asked for depend only on the tile of the station', () => {
  const a = block({ lat: 41.2345, lon: -97.8765 }, 81);
  assert.deepEqual(block({ lat: 41.2, lon: -97.9 }, 81), a);
  assert.ok(a.length > 100 && a.length < 200, String(a.length));
  assert.equal(new Set(a.map(String)).size, a.length);
  assert.ok(block({ lat: 60, lon: 179.95 }, 81).every(([x]) => x >= 0 && x < 2048), 'across the date line');
});

const servers: TestServer[] = [];
after(async () => { for (const s of servers) await s.stop(); });
const start = async (o: StartOptions) => { const s = await startServer(o); servers.push(s); return s; };
/** Flat ground at this height, m. */
const tile = (m: number): Fixture => {
  const p = new PNG({ width: 256, height: 256 });
  for (let i = 0; i < 65536; i++) p.data.set([(m + 32768) >> 8, (m + 32768) & 255, 0, 255], i * 4);
  return { match: 'elevation-tiles', type: 'image/png', bodyBase64: PNG.sync.write(p).toString('base64') };
};
const filler = Array.from({ length: 1000 }, (_, i) => rec({ id: 1000 + i, callsign: 'F' + i, latitude: -30 - i / 1000, longitude: 100.123 }));
const near = [
  rec({ id: 1, callsign: 'NEAR', latitude: 41.2901, longitude: -97.8765 }),
  rec({ id: 2, callsign: 'FAR', latitude: 41.8901, longitude: -97.8765, frequency: 443e6, offset: 5e6 }),
  rec({ id: 3, callsign: 'OFF', latitude: 41.2801, longitude: -97.8765, operational: 0 }),
  rec({ id: 4, callsign: 'ROUGH', latitude: 41.3, longitude: -97.9, frequency: 145e6 }),
];
const list = (rows: object[] = [...near, ...filler]): Fixture => ({ match: 'hearham', body: rows });
const vhf = { antennas: [{ id: 'v', name: 'Test vertical', type: 'collinear', use: 'vhf', heightM: 10, gainDbi: 6, lossDb: 2 }], radios: [{ id: 'v', name: 'Test FM', bands: '2m / 70cm', powerW: 50 }] };

test('the list over flat ground, and one path', async () => {
  const s = await start({ station: vhf, fixtures: [list(), tile(300)] });
  assert.deepEqual((await s.requests()).filter((u) => /elevation/.test(u)), [], 'nothing before it is asked for');
  const [r] = await Promise.all([s.get<ReachReply>('reach'), s.get('reach')]);
  assert.deepEqual(r.items.map((x) => x.call), ['NEAR', 'FAR', 'ROUGH']);
  assert.deepEqual([r.items[0].result, r.items[2].result, r.items[2].two, r.skipped.offAir, r.missingTerrain], ['should', 'none', null, 1, false]);
  assert.ok(r.items[0].two! > r.items[1].two!, 'farther is harder');
  const d = await s.get<ReachDetail>('reach/2');
  assert.ok(d.profile!.km.length <= 300 && d.profile!.km[0] === 0 && Math.abs(d.profile!.km.at(-1)! - d.item.km) < 1.1);
  assert.equal((await s.raw('GET', 'reach/999')).status, 404);
  const tiles = (await s.requests()).filter((u) => /elevation/.test(u));
  assert.equal(tiles.length, new Set(tiles).size, 'each tile once');
  assert.equal(tiles.length, block({ lat: 41.2, lon: -97.9 }, 81).length, 'the whole block, whatever the paths');
  await assertPrivate(s);
  assert.doesNotMatch(JSON.stringify(r), /41\.2345|97\.8765,"callsign|N0CALL/);
  assert.equal((await s.send('settings/reach', 'PUT', { showOff: true })).status, 200);
  const off = await s.get<ReachReply>('reach');
  assert.deepEqual([off.items.at(-1)!.call, off.items.at(-1)!.listedUp], ['OFF', false], 'off the air comes last');
});
test('missing terrain is "not calculated", never sea level', async () => {
  const s = await start({ station: vhf, fixtures: [list()] });
  const r = await s.get<ReachReply>('reach');
  assert.equal(r.missingTerrain, true);
  assert.ok(r.items.every((x) => x.result === 'none'));
});
test('no usable list, no station, no antenna', async () => {
  const short = await start({ station: vhf, fixtures: [list(near), tile(0)] });
  assert.equal((await short.raw('GET', 'reach')).status, 502);
  const none = await start({ config: null, fixtures: [list(), tile(0)] });
  assert.equal((await none.raw('GET', 'reach')).status, 409);
  assert.deepEqual(await none.requests(), []);
  const bare = await start({ station: { antennas: STATION.antennas }, fixtures: [list(), tile(0)] });
  const r = await bare.get<ReachReply>('reach');
  assert.match(r.assumed[0], /No VHF antenna/);
  const empty = await start({ station: vhf, fixtures: [list(filler), tile(0)] });
  assert.deepEqual((await empty.get<ReachReply>('reach')).items, []);
  assert.deepEqual((await empty.requests()).filter((u) => /elevation/.test(u)), [], 'no repeater, no terrain');
});
