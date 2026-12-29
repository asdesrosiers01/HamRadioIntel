// The emergency view: the maths, the weather and plan rules, and the server when sources fail.
import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, test } from 'node:test';
import { PNG } from 'pngjs';
import { USABLE, FIELD, alertsLine, defaultPlan, exactly, forTraffic, forecastBlocks, fourDecimals, internetState, netRow, newRow, nextNets, parsePlan, planWarnings, readAlerts, repeaterRow, simplexReach, tone, twoWay, type Card, type EmergencyState, type NetLine, type Repeaters, type Simplex, type Weather } from '../shared/emergency.ts';
import { D, bearingDeg, distanceKm } from '../shared/geo.ts';
import type { ReachItem } from '../shared/reach.ts';
import type { Grid } from '../shared/types.ts';
import { assertPrivate, startServer, type Fixture, type StartOptions, type TestServer } from './helpers.ts';

const MIN = 60000, HOUR = 60 * MIN, NOW = Date.parse('2026-12-24T18:20:00Z');
const me = { lat: 41.2345, lon: -97.8765 };
const close = (a: number, b: number, by: number, what = '') => assert.ok(Math.abs(a - b) <= by, what + ' ' + a + ' is not ' + b);

test('the weaker direction decides', () => {
  for (const [g, base, w, gain, want] of [[-95, 50, 5, -5, -110], [-95, 50, 50, 0, -95], [-95, 50, 100, 0, -95], [-90, 5, 50, 0, -90], [-90, 100, 5, -5, -108.01]]) close(twoWay(g, base, w, gain), want, 0.01);
});
/** A grid shaped like the one coverage() makes. */
function grid(f: (km: number, bearing: number) => number): Grid {
  const n = 160, dLat = 200 / 111.2 / n, dLon = dLat / Math.cos(me.lat * D), lat0 = me.lat - (dLat * n) / 2, lon0 = me.lon - (dLon * n) / 2;
  const values: (number | null)[] = [];
  for (let r = 0; r <= n; r++) for (let c = 0; c <= n; c++) { const p = { lat: lat0 + r * dLat, lon: lon0 + c * dLon }; const km = distanceKm(me, p); values.push(km > 100 ? null : f(km, bearingDeg(me, p))); }
  return { lat0, lon0, dLat, dLon, rows: n + 1, cols: n + 1, values };
}
test('simplex range by direction, against worked values', () => {
  const plain = (v: number) => v >= USABLE;
  const disc = simplexReach(grid((km) => (km <= 30 ? -80 : -130)), me, plain);
  assert.ok(disc.reachKm.every((k) => k === 29 || k === 30), disc.reachKm.join());
  close(disc.areaKm2, 2801, 84);
  assert.deepEqual(new Set(simplexReach(grid(() => -80), me, plain).reachKm), new Set([100]));
  assert.deepEqual(simplexReach(grid(() => -130), me, plain), { reachKm: Array(16).fill(0), areaKm2: 0 });
  assert.ok(simplexReach(grid((km) => (km <= 45 || (km > 60 && km <= 70) ? -80 : -130)), me, plain).reachKm.every((k) => k === 44 || k === 45), 'a dead ring ends it');
  for (const [kind, km, area] of [['mobile', 47, 7063], ['handheld', 32, 3307]] as const) {
    const r = simplexReach(grid((d) => -60 - Math.round(d)), me, (v) => twoWay(v, 50, FIELD[kind].watts, FIELD[kind].gainDbi) >= USABLE);
    assert.ok(r.reachKm.every((k) => Math.abs(k - km) <= 1), r.reachKm.join());
    close(r.areaKm2, area, area * 0.03);
  }
  const east = simplexReach(grid((km, b) => (km <= 30 && b >= 45 && b <= 135 ? -80 : -130)), me, plain).reachKm;
  assert.ok(east.slice(3, 6).every((k) => k >= 29 && k <= 30) && [0, 8, 12].every((k) => east[k] === 0), east.join());
});

const alert = (id: string, p: object) => ({ properties: { id, event: id, severity: 'Moderate', headline: 'H', areaDesc: 'A', ends: null, expires: null, ...p } });
const at = (min: number) => new Date(NOW + min * MIN).toISOString();
test('which alerts are still in force', () => {
  const list = [alert('ended', { ends: at(-1), expires: at(60) }), alert('lapsed message', { ends: at(60), expires: at(-60), severity: 'Severe', urgency: 'Past' }), alert('worst', { severity: 'Extreme', expires: at(30) }), alert('worst', { severity: 'Extreme', expires: at(30) }), alert('gone', { expires: at(-60) }), { properties: null }, null];
  assert.deepEqual(readAlerts(list, false, NOW).map((a) => a.id), ['worst', 'lapsed message']);
  const old = readAlerts(list, true, NOW);
  assert.deepEqual(old.map((a) => [a.id, a.overdue]), [['worst', false], ['lapsed message', false], ['gone', true]], 'an old copy keeps what may have been renewed');
  assert.ok(!readAlerts(list, true, NOW + 11 * HOUR + MIN).some((a) => a.id === 'gone'), 'for 12 hours');
});
test('"no alerts" is said only for a new list', () => {
  const w = { alerts: [], alertsAt: NOW, alertsStale: false, zones: ['NEC121', 'NEZ048'] };
  const hm = () => '18:20';
  assert.deepEqual(alertsLine(w, NOW + 9 * MIN, hm), { clear: true, line: 'No alerts for NEC121, NEZ048. Checked 18:20.' });
  for (const [x, t] of [[w, NOW + 10 * MIN], [w, NOW - HOUR], [{ ...w, alertsStale: true }, NOW], [{ ...w, alerts: null, alertsAt: null }, NOW]] as const) { const r = alertsLine(x as any, t, hm); assert.ok(!r.clear && /could not be checked/.test(r.line), r.line); }
});
const hour = (i: number, p: object = {}) => ({ startTime: new Date(Math.floor(NOW / HOUR) * HOUR + i * HOUR).toISOString(), endTime: new Date((Math.floor(NOW / HOUR) + i + 1) * HOUR).toISOString(), temperature: 30 + i, temperatureUnit: 'F', windSpeed: '5 mph', probabilityOfPrecipitation: { value: null }, shortForecast: 'Hour ' + i, ...p });
test('forecast blocks', () => {
  const b = forecastBlocks([hour(-1), ...Array.from({ length: 20 }, (_, i) => hour(i, i === 1 ? { windSpeed: '10 to 15 mph' } : i === 4 ? { probabilityOfPrecipitation: { value: 40 } } : {}))], NOW);
  assert.deepEqual([b.length, b[0].low, b[0].high, b[0].wind, b[0].rain, b[1].rain, b[1].words], [4, 30, 32, 15, null, 40, 'Hour 4']);
  assert.equal(b[3].high, 41, 'twelve hours');
  assert.equal(forecastBlocks([hour(0), hour(1)], NOW).length, 1);
  assert.deepEqual(forecastBlocks([hour(-3)], NOW), [], 'run out');
});

const rep = (p: Partial<ReachItem>): ReachItem => ({ id: '1', call: 'N0CALL', city: 'Testville', lat: 41, lon: -97, outMhz: 146.775, inMhz: 146.175, tone: '131.8', mode: 'FM', restriction: '', also: [], listedUp: true, km: 12.3, bearing: 0, result: 'should', reason: '', limit: 'equal', hearDb: 1, workDb: 1, two: 1, notes: [], ...p });
test('repeaters for traffic, and as a row of the plan', () => {
  const list = [rep({ id: 'far', km: 40, outMhz: 147.39, inMhz: 147.99 }), rep({ id: 'twin', call: 'N0TWIN', km: 45, lat: 41.1, outMhz: 147.39, inMhz: 147.99 }), rep({ id: 'may', result: 'may', km: 1, outMhz: 147.39, inMhz: 147.99, lat: 42 }), rep({ id: 'worked', result: 'unlikely', km: 60, mark: { outcome: 'worked', at: 1 } }), rep({ id: 'no', km: 2, outMhz: 145.13, mark: { outcome: 'no', at: 1 } }), rep({ id: 'closed', restriction: 'CLOSED' }), rep({ id: 'off', listedUp: false }), rep({ id: 'near', km: 3, outMhz: 145.27, restriction: 'Emergency-only' })];
  assert.deepEqual(forTraffic(list).map((x) => x.id), ['worked', 'near', 'far', 'may', 'no']);
  assert.deepEqual(forTraffic(list)[2].also, ['N0TWIN'], 'one repeater under two entries');
  const r = repeaterRow('a', rep({}));
  assert.deepEqual([r.rxHz, r.txHz, r.txTone, r.rxTone, r.mode, r.rxWidth, r.name], [146775000, 146175000, '131.8', '', 'A', 'W', 'N0CALL Testville']);
  const dmr = repeaterRow('a', rep({ mode: 'DMR', tone: 'CC1' }));
  assert.deepEqual([repeaterRow('a', rep({ mode: 'YSF/FM' })).mode, dmr.mode, dmr.txWidth, dmr.txTone], ['M', 'D', 'N', 'CC1']);
});
test('tones and frequencies as text', () => {
  assert.deepEqual(['100', '100.00', ' 100.0', '0', '0.00', ' ', 'DCS023', 'NAC293/100.0'].map(tone), ['100.0', '100.0', '100.0', '', '', '', 'DCS023', 'NAC293/100.0']);
  assert.deepEqual([146775000, 7268000, 3987500, 100000, 446006250].map(fourDecimals), ['146.7750', '7.2680', '3.9875', '0.1000', '446.0063']);
  assert.deepEqual([exactly(446006250), exactly(146520000)], ['Exact 446.00625', '']);
});
test('the plan: checks, warnings and rows from nets', () => {
  const p = defaultPlan(NOW, 'America/Chicago', 'N0CALL');
  assert.deepEqual([p.from, p.to, p.preparedAt], ['2026-12-24T13:00', '2026-12-25T01:00', '2026-12-24T12:20']);
  assert.deepEqual(parsePlan(JSON.parse(JSON.stringify(p))), p);
  const row = (x: object) => ({ ...p, rows: [{ ...p.rows[0], ...x }] });
  for (const [bad, say] of [[{ ...p, rows: Array.from({ length: 41 }, (_, i) => newRow('r' + i)) }, /At most 40/], [row({ name: 'x'.repeat(41) }), /Row 1: name must be 40/], [row({ rxHz: 146520000.5 }), /Row 1: RX/], [row({ mode: 'X' }), /mode/], [row({ name: 'a' + String.fromCharCode(7) }), /not allowed/], [{ ...p, zoneName: 'Mars/Base' }, /Time zone/], [{ ...p, zoneName: '' }, /Time zone/], [{ ...p, to: p.from }, /End must be later/], [{ ...p, from: '2026-02-30T10:00' }, /Start/], [null, /not a radio plan/]] as [unknown, RegExp][]) assert.throws(() => parsePlan(bad), say);
  assert.deepEqual(planWarnings(p, NOW), ['The incident has no name.']);
  const w = planWarnings({ ...p, incident: 'Test', rows: [newRow('a', { ch: '1', rxHz: 162550000, txHz: 162550000 }), newRow('b', { ch: '1' }), newRow('c', { ch: '3', name: 'x', txUnknown: true })] }, NOW + 24 * HOUR).join('|');
  for (const say of [/period is over/, /Ch 1 transmits outside/, /Ch 1 has neither/, /Ch 1 is used twice/, /Ch 3: the transmit frequency is not known/]) assert.match(w, say);
  const net: NetLine = { id: 'n', name: 'Net', hz: 146940000, mode: 'FM', tone: '100', repeater: 'Hill', start: null, end: null };
  assert.deepEqual([netRow('a', net).txHz, netRow('a', net).txUnknown, netRow('a', net).txTone], [null, true, '100.0'], 'no invented transmit frequency');
  const hf = netRow('a', { ...net, hz: 7268000, mode: 'LSB', repeater: '', tone: '' });
  assert.deepEqual([hf.txHz, hf.rxWidth, hf.remarks, hf.mode], [7268000, '', 'LSB', 'A']);
});
test('nets to show, and whether the Internet works', () => {
  const n = (id: string, start: number | null, end: number | null): NetLine => ({ id, name: id, hz: null, mode: '', tone: '', repeater: '', start, end });
  assert.deepEqual(nextNets([n('later', NOW + 25 * HOUR, NOW + 26 * HOUR), n('called up', null, null), n('soon', NOW + HOUR, NOW + 2 * HOUR), n('over', NOW - HOUR, NOW - MIN), n('on', NOW - MIN, NOW + MIN), n('bad', NaN, NaN)], NOW).map((x) => x.id), ['on', 'soon', 'called up']);
  const ok = (m: number) => ({ ok: true, at: NOW - m * MIN }), bad = (m: number, error = 'fetch failed') => ({ ok: false, at: NOW - m * MIN, error });
  assert.deepEqual([[ok(2), bad(1)], [ok(9), bad(1), bad(1)], [bad(1, 'HTTP 503')], [bad(1), bad(2, 'The operation was aborted due to timeout')], [bad(1)], [ok(11)]].map((l) => internetState(l, NOW).state), ['working', 'down', 'working', 'down', 'unknown', 'unknown']);
});

// --- The server -------------------------------------------------------------------------------------
const servers: TestServer[] = [];
after(async () => { for (const s of servers) await s.stop(); });
const start = async (o: StartOptions) => { const s = await startServer(o); servers.push(s); return s; };
const png = new PNG({ width: 256, height: 256 });
for (let i = 0; i < 65536; i++) png.data.set([129, 244, 0, 255], i * 4);
const ground: Fixture = { match: 'elevation-tiles', type: 'image/png', bodyBase64: PNG.sync.write(png).toString('base64') };
const listing = { callsign: 'N0CALL', latitude: 41.2901, longitude: -97.8765, frequency: 146775000, offset: -600000, encode: '100.0', decode: '', mode: 'FM', city: 'Testville', restriction: '', operational: 1 };
const list: Fixture = { match: 'hearham', body: [{ ...listing, id: 1 }, ...Array.from({ length: 1000 }, (_, i) => ({ ...listing, id: 10 + i, latitude: -30 - i / 1000, longitude: 100.123 }))] };
const zone = 'https://api.weather.gov/zones/';
const points: Fixture = { match: '/points/41.2,-97.9', body: { properties: { cwa: 'GID', forecastZone: zone + 'forecast/NEZ048', county: zone + 'county/NEC121', forecastHourly: 'https://api.weather.gov/gridpoints/GID/83,96/forecast/hourly', nwr: { transmitter: 'WXL74' } } } };
const soon = (h: number) => new Date(Date.now() + h * HOUR).toISOString();
const alerts = (list: object[] = []): Fixture => ({ match: '/alerts/active', body: { features: list } });
const hourly = (): Fixture => ({ match: '/forecast/hourly', body: { properties: { periods: Array.from({ length: 30 }, (_, i) => ({ startTime: soon(i - 0.5), endTime: soon(i + 0.5), temperature: 30, temperatureUnit: 'F', windSpeed: '5 mph', probabilityOfPrecipitation: { value: 10 }, shortForecast: '<b>Clear</b>' })) } } });
const all = () => [points, alerts([alert('Test Warning', { severity: 'Severe', ends: soon(5) })]), hourly(), list, ground];
const vhf = { antennas: [{ id: 'v', name: 'Test vertical', type: 'collinear', use: 'vhf', heightM: 10, gainDbi: 6, gainDbi70cm: 8, lossDb: 2 }], radios: [{ id: 'v', name: 'Test FM', bands: '2m / 70cm', powerW: 50 }] };
/** Asks again while the card is loading, as the page does. */
const ready = async <T,>(s: TestServer, p: string): Promise<Card<T>> => { for (let i = 0; i < 20; i++) { const c = await s.get<Card<T>>('emergency/' + p); if (c.state !== 'loading') return c; } throw new Error('still loading'); };

test('every card, then the same from the stored copy with the Internet gone', async (t) => {
  const s = await start({ station: vhf, fixtures: all() });
  const w = await ready<Weather>(s, 'weather');
  assert.deepEqual([w.state, w.data!.zones, w.data!.alerts!.length, w.data!.blocks!.length, w.data!.transmitter, w.data!.problems], ['ok', ['NEC121', 'NEZ048'], 1, 4, 'WXL74', []]);
  const asked = await s.requests();
  assert.equal(asked.filter((u) => /\/points\//.test(u)).length, 1, 'the location is asked for once');
  assert.ok(asked.some((u) => /zone=NEC121,NEZ048/.test(u)));
  const reach: Record<string, Simplex> = {};
  for (const q of ['band=2m&field=handheld', 'band=2m&field=mobile', 'band=70cm&field=mobile']) { const c = await ready<Simplex>(s, 'simplex?' + q); assert.equal(c.state, 'ok'); reach[q] = c.data!; t.diagnostic(q + ': ' + c.data!.reachKm.join() + ' km, ' + c.data!.areaKm2 + ' km2'); }
  const one = (q: string) => reach[q].reachKm[4];
  assert.ok(one('band=2m&field=handheld') < one('band=2m&field=mobile') && one('band=70cm&field=mobile') <= one('band=2m&field=mobile'));
  assert.ok(Object.values(reach).every((r) => Math.max(...r.reachKm) - Math.min(...r.reachKm) <= 1 && r.baseW === 50 && !r.antennaAssumed && !r.radioAssumed), 'the same all round on flat ground');
  const r = await ready<Repeaters>(s, 'repeaters');
  assert.deepEqual([r.state, r.data!.items.map((x) => x.id)], ['ok', ['1']]);
  const done = (await s.send('emergency/prepare', 'POST')).json;
  assert.deepEqual(done.items.map((x: any) => x.ok), [true, true, true, true], JSON.stringify(done));
  await assertPrivate(s);

  await s.stop(true);
  await writeFile(path.join(s.dir, 'clock'), String(2 * HOUR));
  const later = await start({ dir: s.dir, fixtures: [], env: { NODE_OPTIONS: '--import ./test/clock.ts', HRI_TEST_CLOCK: path.join(s.dir, 'clock') } });
  const old = await ready<Weather>(later, 'weather');
  assert.deepEqual([old.state, old.data!.alertsStale, old.data!.alerts!.length], ['old', true, 1]);
  assert.ok(Date.now() - old.data!.alertsAt! < 5 * MIN, 'the time is that of the copy');
  assert.equal((await ready<Repeaters>(later, 'repeaters')).data!.items.length, 1);
  assert.equal((await ready<Simplex>(later, 'simplex')).state, 'ok');
  const no = (await later.send('emergency/prepare', 'POST')).json.items;
  assert.deepEqual(no.map((x: any) => x.ok), [false, true, true, true], 'old weather is not called ready');
});
test('a slow source, a broken one, and one that has never answered', async () => {
  const s = await start({ station: vhf, fixtures: [{ ...points, delayMs: 11000 }, alerts(), hourly()] });
  const t = Date.now();
  const [w, st] = await Promise.all([s.get<Card<Weather>>('emergency/weather'), s.get<EmergencyState>('emergency/state').then((x) => ({ x, ms: Date.now() - t }))]);
  assert.ok(w.state === 'loading' && Date.now() - t < 9500 && st.ms < 3000, w.state + ' ' + (Date.now() - t));
  assert.equal((await ready<Weather>(s, 'weather')).state, 'ok', 'it went on by itself');

  const half = await start({ station: vhf, fixtures: [points, { match: '/alerts/active', status: 503 }, hourly()] });
  const h = await ready<Weather>(half, 'weather');
  assert.deepEqual([h.state, h.data!.alerts, h.data!.blocks!.length], ['old', null, 4]);
  assert.match(h.data!.problems.join(), /Alerts: .*HTTP 503/);
  const none = await start({ station: vhf });
  assert.deepEqual([(await ready(none, 'weather')).state, (await ready(none, 'repeaters')).state, (await ready(none, 'simplex')).state], ['failed', 'failed', 'failed']);
  assert.equal((await none.get<EmergencyState>('emergency/state')).internet.state, 'down');
});
test('outside the United States, typed zones, an HF-only station, and no station', async () => {
  const s = await start({ fixtures: [{ match: '/points/', status: 404 }, alerts(), ground] });
  assert.equal((await ready(s, 'weather')).state, 'off');
  const x = (await ready<Simplex>(s, 'simplex')).data!;
  assert.deepEqual([x.radioAssumed, x.antennaAssumed, x.baseW], [true, true, 100]);
  assert.equal((await s.send('settings/weather', 'PUT', { zones: 'KSZ008, KSC123', office: 'ICT' })).status, 200);
  const t = await ready<Weather>(s, 'weather');
  assert.deepEqual([t.state, t.data!.zones, t.data!.alerts, t.data!.blocks, t.data!.zonesTyped], ['old', ['KSC123', 'KSZ008'], [], null, true]);
  assert.match(t.data!.problems.join(), /Forecast/);
  await s.setFixtures([]);
  assert.equal((await s.send('settings/weather', 'PUT', { zones: 'NEZ001', office: 'GID' })).status, 200);
  assert.equal((await ready(s, 'weather')).state, 'failed', 'nothing from the earlier zones');
  const none = await start({ config: null, fixtures: all() });
  assert.deepEqual([(await ready(none, 'weather')).state, (await ready(none, 'repeaters')).state, (await none.get<EmergencyState>('emergency/state')).plan.preparedBy], ['off', 'off', '']);
  assert.deepEqual(await none.requests(), []);
});
test('saving the plan and the board', async () => {
  const s = await start({ station: vhf });
  const file = path.join(s.dir, 'data', 'emergency.json');
  const a = await s.get<EmergencyState>('emergency/state');
  assert.deepEqual([a.rev, a.hasPrevious, a.plan.preparedBy, a.nets], [0, false, 'N0CALL', []]);
  await assert.rejects(readFile(file), 'nothing is written before the first save');
  const secret = 'Quartz ridge';
  const plan = { ...a.plan, incident: secret };
  assert.equal((await s.raw('PUT', 'emergency/plan', { 'Content-Type': 'application/json' }, JSON.stringify({ rev: 0, plan }))).status, 403);
  assert.equal((await s.send('emergency/plan', 'PUT', { rev: 0, plan })).json.rev, 1);
  assert.equal((await s.send('emergency/plan', 'PUT', { rev: 0, plan: { ...plan, incident: 'x' } })).status, 409);
  const bad = await s.send('emergency/plan', 'PUT', { rev: 1, plan: { ...plan, to: plan.from } });
  assert.ok(bad.status === 400 && /End/.test(bad.json.error));
  assert.equal((await s.send('emergency/plan/swap', 'POST', { rev: 1 })).status, 409);
  const fresh = (await s.send('emergency/plan/new', 'POST', { rev: 1 })).json as EmergencyState;
  assert.deepEqual([fresh.rev, fresh.plan.incident, fresh.hasPrevious], [2, '', true]);
  assert.equal((await s.send('emergency/plan/swap', 'POST', { rev: 2 })).json.plan.incident, secret);
  const both = await Promise.all([s.send('emergency/board', 'PUT', { key: 'power', state: 'out', note: secret }), s.send('emergency/board', 'PUT', { key: 'cell', state: 'ok', note: '' })]);
  assert.ok(both.every((b) => b.status === 200 && b.json.rev === 3));
  assert.equal((await s.send('emergency/board', 'PUT', { key: '__proto__', state: 'ok', note: '' })).status, 400);
  assert.ok(!s.output().includes(secret) && !(await s.requests()).join().includes('Quartz'));
  await s.stop(true);
  const again = await start({ dir: s.dir });
  const c = await again.get<EmergencyState>('emergency/state');
  assert.deepEqual([c.rev, c.plan.incident, c.board.power.state, c.board.cell.state], [3, secret, 'out', 'ok']);
  await again.stop(true);
  await writeFile(file, '{"rev": 3, "plan": ');
  const hurt = await start({ dir: s.dir });
  const d = await hurt.get<EmergencyState>('emergency/state');
  assert.ok(d.rev === 0 && /could not be read/.test(d.damaged));
  assert.ok((await readdir(path.dirname(file))).some((n) => /^emergency\.json\.broken-/.test(n)), 'the damaged file is kept');
  assert.equal((await hurt.send('emergency/plan', 'PUT', { rev: 0, plan })).status, 200);
});
test('nets from the net list reach the view', async () => {
  const s = await start({ station: vhf });
  const net = { id: 'a', name: 'Test storm net', type: 'SKYWARN', mhz: 146.94, mode: 'FM', tone: '100', repeater: 'Hill', tz: 'UTC', rule: { kind: 'activated' }, start: '20:00', minutes: 60, remind: false };
  assert.equal((await s.send('nets', 'PUT', { rev: 0, nets: [net, { ...net, id: 'b', name: 'Daily', rule: { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6] } }] })).status, 200);
  const st = await s.get<EmergencyState>('emergency/state');
  assert.deepEqual([st.nets.at(-1)!.name, st.nets.at(-1)!.start, st.nets[0].hz], ['Test storm net', null, 146940000]);
  await writeFile(path.join(s.dir, 'data', 'nets.json'), 'x');
  const broken = await s.get<EmergencyState>('emergency/state');
  assert.ok(broken.nets.length === 0 && broken.netsProblem, 'a broken list is not an empty one');
});
