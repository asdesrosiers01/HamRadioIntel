// Reference values were worked out with separately written formulas before this code existed.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { arrivalAngles, boxSizes, boxTest, gainAt, parsePlace, pathGain, periodEnd, planAntenna, slopeReach, squareOf, watched, weekQuery, windows, wsprChances, type Evidence, type PlanAntenna, type PlannerReply, type Row } from '../shared/planner.ts';
import { antennaGain } from '../shared/propagation.ts';
import { distanceKm } from '../shared/geo.ts';
import { createQueue } from '../server/features/planner/queue.ts';
import { readWeek } from '../server/features/planner/index.ts';
import type { Antenna } from '../shared/types.ts';
import { assertPrivate, startServer, type Fixture, type StartOptions, type TestServer } from './helpers.ts';

const close = (a: number, b: number, by: number, what = '') => assert.ok(Math.abs(a - b) <= by, what + ' ' + a + ' is not ' + b);
const base: PlanAntenna = { id: 'b', name: 'Base', type: 'wire', use: 'hf', heightM: 10, gainDbi: 2, lossDb: 2 };
const [KM, AZ] = [7238.7, 44.4];

test('arrival angles', () => {
  const table: [number, number[]][] = [[0, [87, 88.5, 89]], [100, [80.09, 85.01, 86.67]], [500, [48.41, 66.34, 73.75]], [1500, [17.95, 36.32, 48.41]], [5000, [7.53, 15.6, 22.3]], [7239, [8.19, 13.85, 18.77]], [14923, [4.35, 7.63, 10.55]]];
  for (const [km, want] of table) arrivalAngles(km).forEach((e, i) => close(e, want[i], 0.05, km + ' km'));
});
test('path gain of an antenna for one place', () => {
  const mhz = [7.07, 10.14, 14.1, 21.1, 28.2];
  const table: [string, PlanAntenna, number[]][] = [
    ['reference', { ...base, lossDb: 5 }, [-6.49, -3.73, -1.41, 0.78, 1.43]],
    ['base', base, [-3.49, -0.73, 1.59, 3.78, 4.43]],
    ['6 m', { ...base, heightM: 6 }, [-7.41, -4.66, -2.1, 0.86, 2.7]],
    ['15 m', { ...base, heightM: 15 }, [-0.4, 2.07, 3.79, 4.33, 2.94]],
    ['20 m', { ...base, heightM: 20 }, [1.61, 3.61, 4.43, 2.95, 2.24]],
    ['slope toward', { ...base, groundSlopeDeg: 5, slopeAzimuthDeg: AZ }, [-1.27, 1.37, 3.42, 4.81, 4.23]],
    ['slope away', { ...base, groundSlopeDeg: 5, slopeAzimuthDeg: AZ + 180 }, [-6.51, -3.76, -1.28, 1.44, 2.9]],
    ['slope across', { ...base, groundSlopeDeg: 5, slopeAzimuthDeg: AZ + 90 }, [-3.49, -0.73, 1.59, 3.78, 4.43]],
    ['wire end on', { ...base, azimuthDeg: AZ }, [-8.1, -5.34, -3.03, -0.86, -0.24]],
  ];
  for (const [name, a, want] of table) mhz.forEach((f, i) => close(pathGain(a, f, KM, AZ), want[i], 0.05, name + ' ' + f));
});
test('a saved slope keeps its meaning, and one without a direction is dropped', () => {
  const a: Antenna = { ...base, azimuthDeg: 70, groundSlopeDeg: 6 };
  for (let e = 5; e <= 85; e += 10) for (let az = 0; az < 360; az += 15) close(gainAt(planAntenna(a), 14.1, e, az), antennaGain(a, 14.1, e, az), 1e-9);
  assert.equal(pathGain(planAntenna({ ...base, groundSlopeDeg: 6 }), 14.1, KM, AZ), pathGain(base, 14.1, KM, AZ));
});

const R20: Row[] = [[7, 1, 1, -41], [9, 1, 1, -47], [11, 2, 6, -49], [12, 6, 152, -51], [13, 7, 988, -51], [14, 7, 1271, -51], [15, 7, 1320, -52], [16, 7, 724, -53], [17, 7, 78, -56], [18, 5, 53, -55], [19, 2, 6, -55], [20, 2, 8, -55], [21, 2, 3, -59], [22, 1, 3, -50]]
  .map(([h, days, n, link]) => ({ band: '20m', h, days, n, link }));
const diff = (a: PlanAntenna) => pathGain(a, 14.1, KM, AZ) - pathGain({ ...base, lossDb: 5 }, 14.1, KM, AZ);
const FT8 = [0, 0, 0, 0, 0, 0, 4, 7, 7, 7, 11, 36, 75, 95, 95, 95, 95, 93, 68, 39, 29, 25, 14, 4];
test('chances from a week of reports', () => {
  assert.deepEqual(wsprChances(R20, 'FT8', 100, diff(base)), FT8);
  assert.deepEqual(wsprChances(R20, 'CW', 100, diff(base)), [0, 0, 0, 0, 0, 0, 3, 7, 7, 7, 10, 35, 72, 93, 95, 95, 94, 78, 60, 35, 25, 24, 14, 3]);
  assert.deepEqual(wsprChances(R20, 'SSB', 100, diff(base)), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 4, 5, 6, 6, 5, 3, 1, 1, 1, 1, 1, 1, 0]);
  assert.equal(wsprChances(R20, 'SSB', 100, diff({ ...base, heightM: 20 }))[14], 15);
  assert.equal(wsprChances(R20, 'FT8', 100, diff({ ...base, heightM: 20 }))[14], 95);
  const late = wsprChances([{ band: '20m', h: 23, days: 7, n: 99, link: 0 }], 'WSPR', 100, 0);
  assert.deepEqual([late[0], late[1], late[22], late[23]], [25, 0, 25, 50], 'hours wrap at midnight');
  assert.ok(wsprChances([], 'FT8', 100, 0).every((x) => x === 0));
});
test('two days of reports are too few to judge a band', () => {
  const e = (d: number) => ({ bandDays: { '20m': d } }) as unknown as Evidence;
  assert.deepEqual([watched(e(2), '20m'), watched(e(3), '20m'), watched(e(7), '10m')], [false, true, false]);
});
test('windows', () => {
  const [w, ...more] = windows(FT8, 50);
  assert.deepEqual([w.from, w.hours, w.peak, w.peakAt, more.length], [12, 7, 95, 13, 0]);
  const night = Array.from({ length: 24 }, (_, h) => (h >= 22 || h < 3 ? 80 : 0));
  assert.deepEqual(windows(night, 50).map((x) => [x.from, x.hours]), [[22, 5]]);
  assert.deepEqual(windows(Array(24).fill(60), 50).map((x) => [x.from, x.hours]), [[0, 24]]);
  assert.deepEqual(windows(Array(24).fill(0), 50), []);
});
test('how far a slope must run', () => {
  close(slopeReach(14.1, 10, 10), 810, 1); close(slopeReach(14.1, 10, 15), 384, 1); close(slopeReach(7.07, 10, 15), 696, 1);
});
test('boxes: the date line, the poles, and never an overlap', () => {
  assert.match(boxTest('tx', { lat: 0.5, lon: 179 }, 300), /tx_lon >= .* OR tx_lon <= -/);
  const pole = boxTest('rx', { lat: 89.5, lon: 1 }, 500);
  assert.ok(!pole.includes('lon') && pole.endsWith('90.0'));
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 10000; i++) {
    const a = squareOf({ lat: rnd() * 150 - 75, lon: rnd() * 360 - 180 });
    const b = squareOf(i % 2 ? { lat: Math.max(-75, Math.min(75, a.lat + rnd() * 10 - 5)), lon: a.lon + rnd() * 16 - 8 } : { lat: rnd() * 150 - 75, lon: rnd() * 360 - 180 });
    const km = distanceKm(a, b);
    if (km < 300) continue;
    const s = boxSizes(km);
    assert.ok(s.home >= 100 && s.home <= 300 && s.place >= 100 && s.place <= 500);
    const dLon = Math.abs(((a.lon - b.lon + 540) % 360) - 180);
    const width = (p: { lat: number }, r: number) => r / 111.2 / Math.cos((p.lat * Math.PI) / 180);
    assert.ok(Math.abs(a.lat - b.lat) > (s.home + s.place) / 111.2 || dLon > width(a, s.home) + width(b, s.place), JSON.stringify([a, b]));
  }
});
test('the week ends on a 3-hour mark, 30 minutes to 3.5 hours ago', () => {
  for (let t = 1.79e12; t < 1.79e12 + 2e7; t += 61000) { const ago = t / 1000 - periodEnd(t); assert.ok(periodEnd(t) % 10800 === 0 && ago >= 1800 && ago <= 12600); }
});
test('places as people write them', () => {
  assert.deepEqual(parsePlace('JO50'), { lat: 50.5, lon: 11 });
  assert.deepEqual(parsePlace(' 50, -10.5 '), { lat: 50, lon: -10.5 });
  for (const bad of ['', 'JO', '95, 10', '50', '50,190', 'x, y', '1;2']) assert.equal(parsePlace(bad), null, bad);
});
test('counts that come as text give the same result', () => {
  const rows = [[14, 13, [0, 1, 2], 9, -51], [14, 14, [2, 3], 4, -52], [99, 1, [0], 1, 1], null].filter(Boolean) as unknown[][];
  const text = rows.map((r) => r.map((x) => (Array.isArray(x) ? x.map(String) : String(x))));
  assert.deepEqual(readWeek(text), readWeek(rows));
  assert.deepEqual(readWeek(rows).bandDays, { '20m': 4 });
});

test('questions wait their turn, and a refusal stops them all for an hour', async () => {
  let t = 0;
  const run = createQueue({ now: () => t, sleep: async (ms) => { t += ms; } });
  const starts: number[] = [];
  let busy = 0;
  const job = async () => { assert.equal(++busy, 1); starts.push(t); t += 3000; await null; busy--; };
  const all = await Promise.allSettled([run(job), run(job), run(job), run(job)]);
  assert.deepEqual(starts, [0, 10000, 20000]);
  assert.match((all[3] as PromiseRejectedResult).reason.message, /Busy/);
  await assert.rejects(run(async () => { throw new Error('WSPR.live is unavailable: HTTP 429'); }));
  await assert.rejects(run(job), /pause/);
  t += 3600001;
  await run(job);
  assert.equal(starts.length, 4);
});

const servers: TestServer[] = [];
after(async () => { for (const s of servers) await s.stop(); });
/** Reports are off until the owner turns them on. */
const ON = { planner: { wspr: true } };
const start = async (o: StartOptions) => { const s = await startServer({ settings: ON, ...o }); servers.push(s); return s; };
const week: Fixture = { match: 'wspr.live', body: { data: R20.map((r) => [14, r.h, Array.from({ length: r.days }, (_, i) => i), String(r.n), r.link]) } };
const asked = async (s: TestServer) => (await s.requests()).filter((u) => u.includes('wspr.live'));

test('a plan from reports: one question, no exact place, nothing about the station in the reply', async () => {
  const s = await start({ fixtures: [week] });
  const r = await s.get<PlannerReply>('planner?lat=50.1234&lon=10.5678');
  assert.deepEqual([r.evidence.state, r.evidence.bandDays, r.evidence.rows.length, r.basisOk], ['ok', { '20m': 7 }, 14, false]);
  assert.deepEqual([Object.keys(r.model).length, r.model['20m'].length, r.sun.here.length], [11, 24, 24]);
  await s.get('planner?lat=50.1234&lon=10.5678');
  assert.equal((await asked(s)).length, 1);
  await assertPrivate(s);
  assert.doesNotMatch(decodeURIComponent((await asked(s))[0]), /50\.12|10\.56|N0CALL/);
  assert.doesNotMatch(JSON.stringify(r), /41\.23|97\.87|N0CALL|Testville/);
});
test('bad places are refused and never asked about', async () => {
  const s = await start({ fixtures: [week] });
  for (const q of ['', '?lat=1', '?lat=&lon=5', '?lat=NaN&lon=5', '?lat=95&lon=5', '?lat=1;DROP&lon=5', '?lat=1&lat=2&lon=5', '?lat=5&lon=181']) assert.equal((await s.raw('GET', 'planner' + q)).status, 400, q);
  assert.deepEqual(await asked(s), []);
});
test('without reports the plan still answers and says so', async () => {
  for (const f of [{ status: 429 }, { status: 500 }, { body: '<html>' }, { down: true }]) {
    const s = await start({ fixtures: [{ match: 'wspr.live', ...f }] });
    const r = await s.get<PlannerReply>('planner?lat=50&lon=10');
    assert.deepEqual([r.evidence.state, r.evidence.rows, r.model['20m'].length], ['error', [], 24], JSON.stringify(f));
    assert.ok(r.evidence.reason);
    if (f.status === 429) { await s.get('planner?lat=-30&lon=150'); assert.equal((await asked(s)).length, 1, 'another place is not asked about either'); }
  }
});
test('near places, the setting, and a station not yet entered send nothing', async () => {
  const near = await start({ fixtures: [week] });
  assert.equal((await near.get<PlannerReply>('planner?lat=41.5&lon=-97')).evidence.state, 'near');
  const off = await start({ fixtures: [week], settings: {} });
  assert.equal((await off.get<PlannerReply>('planner?lat=50&lon=10')).evidence.state, 'off');
  const fresh = await start({ fixtures: [week], config: null });
  assert.equal((await fresh.get<PlannerReply>('planner?lat=50&lon=10')).evidence.state, 'off');
  for (const s of [near, off, fresh]) assert.deepEqual(await asked(s), []);
});
test('the question itself', () => {
  const q = weekQuery(squareOf({ lat: 41.2345, lon: -97.8765 }), squareOf({ lat: 50, lon: 10 }), 1800000000 - (1800000000 % 10800));
  assert.match(q, /^SELECT .* FROM wspr\.rx WHERE time >= .* AND band IN .* FORMAT JSONCompact$/);
  assert.doesNotMatch(q, /41\.23|97\.87/);
});
