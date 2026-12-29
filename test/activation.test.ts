import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, test } from 'node:test';
import { PNG } from 'pngjs';
import { cardText, chirpCsv, parseCsv, parseParks, planLines, restore, searchParks, shiftHours, shiftsIn, sunIn, utcSplit, type Outlook, type OutlookReply, type ParksReply, type Plan } from '../shared/activation.ts';
import { ionoFor, planHours } from '../server/features/activation/plan.ts';
import type { Ionosphere } from '../shared/propagation.ts';
import { assertPrivate, startServer, type Fixture, type StartOptions, type TestServer } from './helpers.ts';

const HOUR = 3600000;
const HEAD = '"reference","name","active","entityId","locationDesc","latitude","longitude","grid"';
const line = (ref: string, name: string, lat: number | string, lon: number | string, active = '1', where = 'XX-TS') => [ref, name, active, '0', where, lat, lon, ''].map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(',');
/** Every park here is invented. */
const CSV = [HEAD, line('XX-0001', 'Test Lake State Park', 41.5, -97.9), line('XX-0002', 'Far Test Forest', 44.5, -69), line('XX-0003', 'Closed Park', 41.4, -97.9, '0'), line('XX-0004', 'Nowhere', 0, 0), line('XX-0005', 'No Place', '', ''), line('XX-0011', 'Test River Trail', 41.6, -98.1, '1', 'XX-TS,XX-TT')].join('\r\n');

test('reading the park list', () => {
  assert.deepEqual(parseCsv(String.fromCharCode(0xfeff) + 'a,"b, ""c""\nd",e\r\n1,,\n'), [['a', 'b, "c"\nd', 'e'], ['1', '', '']]);
  const r = parseParks(CSV);
  assert.deepEqual([r.parks.map((p) => p.ref), r.skipped], [['XX-0001', 'XX-0002', 'XX-0011'], 3]);
  assert.deepEqual(parseParks('longitude,active,name,latitude,reference\n-97.5,1,"A ""B""\nC",41.5,xx-9').parks, [{ ref: 'XX-9', name: 'A "B" C', where: '', lat: 41.5, lon: -97.5 }]);
  for (const [bad, why] of [['<html></html>', /not the park list/], ['', /not the park list/], [HEAD, /no active park/], [HEAD + '\n"XX-1', /cut short/], [HEAD + '\n' + line('XX-1', 'x', 95, 0), /no active park/]] as const) assert.throws(() => parseParks(bad), why);
});
test('searching parks', () => {
  const p = (ref: string, name: string, lat: number) => ({ ref, name, where: '', lat, lon: 0 });
  const all = [p('XX-10', 'Pine Hill', 1), p('XX-1', 'Oak', 50), p('XX-12', 'Hill of Pine', 0.5), p('YY-1', 'Pine', 0)];
  const refs = (q: string) => searchParks(all, q, { lat: 0, lon: 0 }).map((x) => x.ref);
  assert.deepEqual([refs('xx-1'), refs('hill pine'), refs('zzz')], [['XX-1', 'XX-12', 'XX-10'], ['XX-12', 'XX-10'], []]);
});
test('shifts, the UTC day and the sun', () => {
  assert.deepEqual([-68.2034, -98.6, 179].map(shiftHours), [{ late: 23, early: 7 }, { late: 1, early: 9 }, { late: 6, early: 14 }]);
  const at = (t: string) => Date.parse(t);
  const s = (lon: number, start: string, h: number) => shiftsIn(lon, at(start), at(start) + h * HOUR, false).map((x) => [x.name, new Date(x.start).toISOString()]);
  assert.deepEqual(s(-68.2034, '2026-06-10T02:00Z', 2), [['Late Shift', '2026-06-09T23:00:00.000Z']]);
  assert.deepEqual(s(-98.6, '2026-06-10T23:30Z', 3), [['Late Shift', '2026-06-11T01:00:00.000Z']]);
  assert.deepEqual(utcSplit(at('2026-06-10T22:30Z'), at('2026-06-11T01:30Z')), { before: 90, after: 90 });
  assert.equal(utcSplit(at('2026-06-10T21:00Z'), at('2026-06-11T00:00Z')), null);
  const sun = sunIn({ lat: 40, lon: -98 }, at('2026-12-21T13:00Z'), at('2026-12-22T01:00Z'));
  assert.deepEqual(sun.map((x) => [x.type, x.inVisit]), [['sunrise', true], ['sunset', true]]);
  [at('2026-12-21T13:51Z'), at('2026-12-21T23:11Z')].forEach((t, i) => assert.ok(Math.abs(sun[i].time - t) <= 120000));
  assert.deepEqual(sunIn({ lat: 40, lon: -98 }, at('2026-12-21T16:00Z'), at('2026-12-21T17:00Z')).map((x) => [x.type, x.inVisit]), [['sunset', false]]);
  assert.deepEqual(sunIn({ lat: 89, lon: 0 }, at('2026-06-21T00:00Z'), at('2026-06-21T03:00Z')), []);
});

const iono: Ionosphere = { time: Date.parse('2026-06-21T18:00Z'), ssn: 80, kp: 2, soundings: [], drap: null };
const run = (o: object = {}) => planHours({ tx: { lat: 40, lon: -98 }, watts: 20, antenna: 'wire', iono, start: iono.time, hours: 1, mode: 'CW', ...o });
test('HF by hour', () => {
  // Values of the model itself, to notice a change; they are not measurements. Make them again when the model changes.
  const table: [object, string | null, Record<string, string>][] = [
    [{}, '40m', { '80m': '6/0/0', '60m': '26/5/0', '40m': '40/15/1', '30m': '15/25/5', '20m': '6/11/12', '15m': '2/9/5' }],
    [{ mode: 'SSB' }, '40m', { '40m': '6/1/0', '20m': '0/1/1' }],
    [{ mode: 'FT8' }, '40m', { '40m': '62/34/4', '20m': '17/28/28' }],
    [{ start: iono.time + 12 * HOUR }, '80m', { '80m': '61/33/10', '40m': '1/4/17' }],
    [{ antenna: 'vertical' }, '30m', { '40m': '19/12/1' }], [{ antenna: 'dipole' }, '40m', { '40m': '50/21/1' }],
  ];
  for (const [o, best, want] of table) {
    const [h] = run(o);
    assert.equal(h.best, best, JSON.stringify(o));
    for (const [id, v] of Object.entries(want)) { const b = h.bands.find((x) => x.id === id)!; v.split('/').forEach((n, i) => assert.ok(Math.abs([b.near, b.mid, b.far][i] - Number(n)) <= 3, id + ' ' + [b.near, b.mid, b.far] + ' is not ' + v)); }
  }
  assert.ok(run({ watts: 20 })[0].bands.some((b) => b.id === '30m') && !run({ mode: 'SSB' })[0].bands.some((b) => ['30m', '160m', '6m'].includes(b.id)));
  assert.equal(run({ watts: 0.1, mode: 'SSB' })[0].best, null);
  const long = run({ hours: 12 });
  assert.deepEqual(long[5], run({ start: iono.time + 5 * HOUR })[0], 'each hour stands alone');
  assert.deepEqual([long[8].climatology, long[9].climatology], [false, true]);
  assert.ok(long.every((h) => h.best !== '60m'));
  assert.match(planLines(long)[0], /^18:00 to \d\d:00 UTC: 40m/);
});
test('today\'s flare and storm do not count for a later day', () => {
  const drap = { lat0: -90, lon0: -180, dLat: 90, dLon: 90, rows: 3, cols: 4, values: Array(12).fill(25) };
  const bad: Ionosphere = { ...iono, drap, kp: 7, kpHistory: [7, 7, 7] };
  const far = (o: object) => run({ antenna: 'dipole', ...o })[0].bands;
  assert.ok(far({ iono: { ...iono, drap } }).find((b) => b.id === '20m')!.score < far({}).find((b) => b.id === '20m')!.score);
  assert.deepEqual(far({ iono: { ...iono, drap }, start: iono.time + 3 * HOUR }), far({ start: iono.time + 3 * HOUR }));
  assert.equal(ionoFor(bad, iono.time + 3 * HOUR).kp, 7);
  assert.deepEqual(far({ iono: bad, start: iono.time + 25 * HOUR }), far({ start: iono.time + 25 * HOUR }));
});

const rep = (o: Partial<Outlook> = {}): Outlook => ({ call: 'N0CALL', mhz: 146.94, offset: -0.6, mode: 'FM', tone: '100.0', city: 'Testville', km: 12.3, bearing: 90, result: 'may', note: '', ...o });
test('the card and the CHIRP file', () => {
  const start = Date.parse('2026-06-10T22:00Z');
  const plan: Plan = { park: { ref: 'XX-0001', name: 'A very long name '.repeat(8), where: 'XX-TS', lat: 41.5, lon: -97.9 }, position: { lat: 41.5, lon: -97.9, grid: 'EN11bm' }, pinKm: null, start, end: start + 3 * HOUR, utcSplit: utcSplit(start, start + 3 * HOUR), shifts: [], sun: [], hours: run({ hours: 3 }), basisOk: false, soundings: 0, mode: 'CW', watts: 20, antenna: 'wire' };
  const card = cardText(plan, [rep({ city: 'x'.repeat(150) })], (t) => 'local ' + t, start);
  assert.ok(card.split('\n').every((l) => l.length <= 80), card);
  for (const want of [/22:00 to 2026-06-11 01:00 UTC/, /10 contacts/, /Estimates only/, /WARNING: 00:00 UTC/, /are a guess/, /do not count/]) assert.match(card.replace(/\s+/g, ' '), want);
  assert.match(cardText(plan, null, String, start), /Repeaters were not checked/);
  const csv = chirpCsv([rep(), rep({ mode: 'DMR' }), rep({ call: '=1+1', tone: 'D023', offset: 5 }), rep({ tone: '' })]).trim().split('\n');
  assert.equal(csv.length, 4);
  assert.match(csv[1], /^"0","N0CALL","146.940000",-,"0.600000","Tone","100.0"/);
  assert.match(csv[2], /"'=1\+1".*,\+,"5.000000","","88.5".*Check tone: D023/);
  assert.match(csv[3], /Check tone: not listed/);
});
test('what the page kept', () => {
  const now = Date.parse('2026-06-10T12:20Z');
  assert.deepEqual(restore('{broken', now), { park: null, spot: '', start: Date.parse('2026-06-10T13:00Z'), hours: 3 });
  assert.equal(restore(JSON.stringify({ start: now - 2 * HOUR }), now).start, Date.parse('2026-06-10T13:00Z'));
  assert.equal(restore(JSON.stringify({ start: now - HOUR / 2, hours: 99 }), now).start, now - HOUR / 2);
  assert.equal(restore(JSON.stringify({ park: { ref: 'XX-1', name: 'n', where: '', lat: 'x', lon: 0 } }), now).park, null);
});

const servers: TestServer[] = [];
after(async () => { for (const s of servers) await s.stop(); });
const start = async (o: StartOptions = {}) => { const s = await startServer(o); servers.push(s); return s; };
const imported = (s: TestServer, csv = CSV) => s.send('activation/parks/import', 'POST', { csv, savedAt: 1e12 });
test('the list is loaded from a file, kept, and never asked for', async () => {
  let s = await start();
  assert.deepEqual(await s.get('activation/parks'), { at: null, listed: 0, matches: 0, parks: [] });
  assert.equal((await s.get<Plan>('activation/plan?lat=41.5&lon=-97.9')).park, null);
  assert.deepEqual((await imported(s)).json, { at: 1e12, listed: 3, skipped: 3 });
  await s.stop(true);
  s = await start({ dir: s.dir });
  const r = await s.get<ParksReply>('activation/parks');
  assert.deepEqual([r.at, r.listed, r.matches, r.parks.map((p) => p.ref)], [1e12, 3, 2, ['XX-0001', 'XX-0011']]);
  assert.ok(Math.abs(r.parks[0].km! - 29.6) < 0.2);
  assert.deepEqual((await s.get<ParksReply>('activation/parks?q=forest')).parks.map((p) => p.ref), ['XX-0002']);
  const saved = path.join(s.dir, 'data', 'parks.json');
  const before = await readFile(saved, 'utf8');
  for (const bad of ['<html>', '']) assert.equal((await imported(s, bad)).status, 400);
  assert.equal((await s.send('activation/parks/import', 'POST', {})).status, 400);
  assert.equal(await readFile(saved, 'utf8'), before);
  const p = await s.get<Plan>('activation/plan?ref=xx-0011&hours=12&lat=41.61&lon=-98.1');
  assert.deepEqual([p.park!.ref, p.hours.length, Math.round(p.pinKm! * 10), p.basisOk], ['XX-0011', 12, 11, false]);
  assert.ok(p.shifts.length && p.shifts.every((x) => x.approximate));
  assert.ok(!(await s.requests()).some((u) => /pota\.app/.test(u)));
  await assertPrivate(s);
  await s.stop(true);
  await writeFile(saved, before.slice(0, 50));
  s = await start({ dir: s.dir });
  assert.equal((await s.get<ParksReply>('activation/parks')).listed, 0);
  assert.equal(await readFile(saved, 'utf8'), before.slice(0, 50), 'a damaged list is kept');
  assert.match(s.output(), /park list is damaged/);
});
test('bad input is refused in plain words', async () => {
  const s = await start();
  const at = 'activation/plan?lat=41.5&lon=-97.9';
  for (const q of ['&hours=0', '&hours=13', '&hours=2.5', '&mode=AM', '&antenna=beam', '&watts=0', '&watts=x', '&start=yesterday', '&start=' + new Date(Date.now() + 8 * 24 * HOUR).toISOString(), '&start=' + new Date(Date.now() - 2 * HOUR).toISOString()]) {
    const r = await s.raw('GET', at + q);
    assert.equal(r.status, 400, q); assert.match(r.json.error, /must/);
  }
  for (const q of ['activation/plan', 'activation/plan?lat=86&lon=0', 'activation/plan?lat=1', 'activation/grid?lat=1&lon=1&band=2m', 'activation/repeaters?lat=1&lon=1&vhf=x']) assert.equal((await s.raw('GET', q)).status, 400, q);
  assert.equal((await s.raw('GET', 'activation/plan?ref=XX-9')).status, 404);
  assert.equal((await s.get('activation/grid?lat=41.5&lon=-97.9&band=20m')).grid.values.length, 35 * 72);
  const none = await start({ config: null });
  assert.equal((await imported(none)).status, 200);
  assert.equal((await none.raw('GET', 'activation/parks')).status, 409);
  assert.equal((await none.get<ParksReply>('activation/parks?q=lake')).parks[0].km, null, 'no distance from the example station');
});

const tile = (): Fixture => {
  const p = new PNG({ width: 256, height: 256 });
  for (let i = 0; i < 65536; i++) p.data.set([129, 44, 0, 255], i * 4);
  return { match: 'elevation-tiles', type: 'image/png', bodyBase64: PNG.sync.write(p).toString('base64') };
};
const rec = (o: object) => ({ id: 1, callsign: 'N0CALL', latitude: 41.5512, longitude: -97.9123, frequency: 146940000, offset: -600000, mode: 'FM', operational: 1, encode: '100.0', city: 'Testville', restriction: '', ...o });
const rows = [rec({}), rec({ id: 2, callsign: 'FAR', latitude: 41.9012, frequency: 443e6, offset: 5e6 }), rec({ id: 3, callsign: 'AWAY', latitude: 43.1234 }), ...Array.from({ length: 1000 }, (_, i) => rec({ id: 1000 + i, callsign: 'F' + i, latitude: -30 - i / 1000, longitude: 100.123 }))];
test('repeaters from the park', async () => {
  const s = await start({ fixtures: [{ match: 'hearham', body: rows }] });
  const at = 'activation/repeaters?lat=41.5678&lon=-97.9';
  const none = await s.get<OutlookReply>(at);
  assert.deepEqual([none.missingTerrain, none.matches, none.repeaters.every((x) => x.result === 'none')], [true, 2, true]);
  await s.stop();
  const t = await start({ fixtures: [{ match: 'hearham', body: rows }, tile()] });
  const hand = await t.get<OutlookReply>(at);
  assert.deepEqual(hand.repeaters.map((x) => [x.call, x.offset]), [['N0CALL', -0.6], ['FAR', 5]]);
  assert.equal(hand.repeaters[0].result, 'should', '2 km over flat ground');
  const rank = (r: OutlookReply) => ['should', 'may', 'unlikely'].indexOf(r.repeaters.find((x) => x.call === 'FAR')!.result);
  assert.ok(rank(hand) >= 0 && rank(await t.get<OutlookReply>(at + '&vhf=mobile')) <= rank(hand), 'more power is not worse');
  for (const u of await t.requests()) assert.ok(!/41\.567/.test(u), 'planned position sent: ' + u);
  await assertPrivate(t);
  const down = await start();
  assert.equal((await down.raw('GET', at)).status, 502);
  assert.equal((await down.raw('GET', 'activation/plan?lat=41.5&lon=-97.9')).status, 200);
});
