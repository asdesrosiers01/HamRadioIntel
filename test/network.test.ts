// What the server does with good, bad and missing answers from the Internet, seen through its own pages.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { STATION, assertPrivate, startServer, until, type Fixture, type StartOptions, type TestServer } from './helpers.ts';

const servers: TestServer[] = [];
const start = async (o?: StartOptions) => { const s = await startServer(o); servers.push(s); return s; };
after(async () => { for (const s of servers) await s.stop(); });

const HOUR = 3600000;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const alert = (id: string, p: { ugc?: string[]; vtec?: string; box?: [number, number]; event?: string } = {}) => ({
  id, geometry: p.box ? { type: 'Polygon', coordinates: [[[p.box[1] - 1, p.box[0] - 1], [p.box[1] + 1, p.box[0] - 1], [p.box[1] + 1, p.box[0] + 1], [p.box[1] - 1, p.box[0] + 1], [p.box[1] - 1, p.box[0] - 1]]] } : null,
  properties: { id, event: p.event ?? 'Test Warning', headline: 'Headline ' + id, areaDesc: 'Test County', severity: 'Severe', certainty: 'Likely', sent: iso(-60000), expires: iso(HOUR), ends: iso(2 * HOUR), geocode: { UGC: p.ugc ?? [] }, parameters: p.vtec ? { VTEC: [p.vtec] } : {} },
});
const points: Fixture = { match: 'api.weather.gov/points/', body: { properties: { cwa: 'QQQ', forecastZone: 'https://api.weather.gov/zones/forecast/QQZ001', county: 'https://api.weather.gov/zones/county/QQC003', relativeLocation: { properties: { state: 'QQ' } } } } };
const list = (...features: object[]): Fixture => ({ match: 'api.weather.gov/alerts/active', body: { features } });
/** Only the weather rule, at any hour. */
const only = { alerts: { quietOn: false }, flare: { on: false }, aurora: { on: false }, passes: { on: false } };
const rule = async (s: TestServer) => (await s.get('notices')).rules.find((r: any) => r.kind === 'weather');
/** Makes every cached answer older, as if time had passed. */
async function age(s: TestServer, ms: number) {
  const dir = path.join(s.dir, 'data', 'cache');
  for (const n of await readdir(dir)) { const f = path.join(dir, n); const e = JSON.parse(await readFile(f, 'utf8')); await writeFile(f, JSON.stringify({ ...e, at: e.at - ms })); await utimes(f, new Date(), new Date()); }
}

test('severe weather reaches an open page: by shape, by zone, and not from the next zone', async () => {
  const s = await start({ settings: only, fixtures: [points, list(
    alert('shape', { box: [41, -98], vtec: '/O.NEW.KQQQ.TO.W.0001.260101T0000Z-260101T0100Z/' }), alert('zone', { ugc: ['QQC003'] }), alert('next', { ugc: ['QQZ002'] }), alert('far', { box: [30, -80] }),
  )] });
  assert.equal((await rule(s)).state, 'waiting');
  const page = await s.live();
  await until('two alerts', () => page.named('notice').length === 2);
  assert.deepEqual(page.named('notice').map((p) => p.body.split('\n')[0]).sort(), ['Headline shape', 'Headline zone']);
  const n = await s.get('notices');
  assert.deepEqual(n.active.map((a: any) => a.key).sort(), ['KQQQ.TO.W.0001', 'zone']);
  assert.match(n.active.find((a: any) => a.key === 'zone').why, /QQC003 is named/);
  assert.equal((await s.get('alerts')).length, 2, 'the map gets only those with a shape');

  // The same event in a new message, after a restart: no second alert.
  assert.equal((await s.send('notices/' + n.active.find((a: any) => a.key === 'zone').id + '/dismiss', 'POST')).json.active.length, 1);
  assert.equal((await s.get('notices')).dismissed, 1, 'dismissed, but still in force');
  await s.stop(true);
  await age(s, HOUR);
  const again = await start({ dir: s.dir, fixtures: [points, list(alert('reissued', { box: [41, -98], vtec: '/O.CON.KQQQ.TO.W.0001.000000T0000Z-260101T0100Z/' }), alert('zone', { ugc: ['QQC003'] }))] });
  const page2 = await again.live();
  await until('checked again', async () => (await rule(again)).state === 'ok');
  const after2 = (await again.get('notices')).active;
  assert.deepEqual([after2.length, after2[0].body.split('\n')[0]], [1, 'Headline reissued']);
  assert.equal(page2.named('notice').length, 0);
  await assertPrivate(again);
  assert.ok((await again.requests()).some((u) => u.endsWith('/points/41.2,-97.9')), 'the rounded location');
  assert.equal((await again.requests()).filter((u) => u.includes('/points/')).length, 1, 'asked once in 30 days');
});
test('outside the coverage of the service the rule is off, not broken', async () => {
  const s = await start({ settings: only, fixtures: [{ match: '/points/', status: 404 }, list()] });
  await s.live();
  await until('off', async () => (await rule(s)).state === 'off');
  assert.equal((await rule(s)).reason, 'Outside National Weather Service coverage');
});
test('no answer is reported as not knowing, never as clear', async () => {
  const s = await start({ settings: only, fixtures: [{ match: '/points/', status: 500 }, list(alert('elsewhere', { box: [30, -80] }))] });
  await s.live();
  await until('unknown', async () => (await rule(s)).state === 'unknown');
  assert.match((await rule(s)).reason, /NWS location is unavailable: HTTP 500/);
  await s.setFixtures([list(alert('elsewhere', { box: [30, -80] }))]);
  assert.equal((await s.send('settings/weather', 'PUT', { zones: 'QQZ001', office: 'QQQ' })).status, 200);
  await until('ok with typed zones', async () => (await rule(s)).state === 'ok');
});
test('aurora: one source can start an alert, but only both can say there is none', async () => {
  const kp = (v: number): Fixture => ({ match: 'planetary-k-index', body: [{ time_tag: iso(-HOUR).slice(0, 19), Kp: v }] });
  const oval: Fixture = { match: 'ovation', body: { 'Forecast Time': iso(0), coordinates: [[0, 0, 0], [262, 41, 1]] } };
  const down: Fixture = { match: 'planetary-k-index', status: 500 };
  const check = async (...fixtures: Fixture[]) => {
    const s = await start({ settings: { ...only, weather: { on: false }, aurora: { on: true } }, fixtures });
    await s.live();
    const mine = async () => (await s.get('notices')).rules.find((r: any) => r.kind === 'aurora');
    await until('aurora checked', async () => (await mine()).state !== 'waiting');
    return { ...(await mine()), titles: (await s.get('notices')).active.map((a: any) => a.title) };
  };
  const [half, clear, storm] = await Promise.all([check(down, oval), check(kp(2), oval), check(kp(7), { match: 'ovation', status: 500 })]);
  assert.deepEqual([half.state, half.reason, half.titles], ['unknown', 'NOAA Kp missing or too old', []]);
  assert.deepEqual([clear.state, clear.titles], ['ok', []]);
  assert.deepEqual([storm.state, storm.titles], ['ok', ['Aurora possible, Kp 7']]);
});
test('no rule runs before the station is entered', async () => {
  const s = await start({ config: null, fixtures: [points, list()] });
  await s.live();
  await until('off', async () => (await rule(s)).state === 'off');
  assert.equal((await rule(s)).reason, 'Enter your station under Setup first');
  assert.deepEqual(await s.requests(), []);
});
test('nothing is fetched when no page is open', async () => {
  const s = await start({ fixtures: [points, list()] });
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(await s.requests(), []);
});
test('a good status with a bad body keeps the old copy and marks it stale', async () => {
  const quake = { match: 'earthquake.usgs.gov', body: { features: [{ id: 'one' }] } };
  const s = await start({ fixtures: [quake] });
  assert.equal((await s.get('quakes')).features[0].id, 'one');
  await s.stop(true);
  await age(s, HOUR);
  const again = await start({ dir: s.dir, fixtures: [{ ...quake, body: '<html>Down for maintenance</html>' }] });
  assert.equal((await again.get('quakes')).features[0].id, 'one');
  const feed = (await again.get('status')).feeds.find((f: any) => f.feed === 'USGS earthquakes');
  assert.equal(feed.ok, false);
  await again.get('quakes');
  assert.equal((await again.requests()).filter((u) => u.includes('usgs')).length, 2, 'it waits before it asks again');
});
test('a source that refuses is left alone for an hour, and a source that is down gives a plain error', async () => {
  const s = await start({ fixtures: [{ match: 'earthquake.usgs.gov', status: 403 }] });
  for (let i = 0; i < 3; i++) assert.equal((await s.raw('GET', 'quakes')).status, 502);
  assert.equal((await s.requests()).length, 1);
  assert.match((await s.raw('GET', 'nhc')).json.error, /NHC storms is unavailable/);
});
test('no request of any page holds the exact location', async () => {
  const s = await start({ fixtures: [points, list()], station: { notify: { ...STATION.notify, satellites: ['TEST SAT'] } } });
  await s.live();
  for (const p of ['solar', 'soundings', 'drap', 'aurora', 'prop/outlook', 'prop/validate', 'prop/grid?band=20m', 'coverage?band=2m', 'ducting', 'spots/wspr', 'spots/wspr?who=area', 'spots/psk', 'spots/psk?who=area', 'spots/heat', 'pota', 'dx', 'summits', 'repeaters?km=100', 'mesh', 'sats/amateur', 'alerts', 'nhc', 'news']) await s.raw('GET', p);
  await until('weather checked', async () => (await rule(s)).state === 'ok');
  const all = await s.requests();
  assert.ok(all.length > 15, all.length + ' requests');
  assert.ok(!all.some((u) => u.startsWith('BLOCKED')), 'only fetch is used: ' + all.filter((u) => u.startsWith('BLOCKED')));
  assert.ok(!all.some((u) => /sota/i.test(u)), 'the SOTA API is never asked');
  await assertPrivate(s);
});
test('live streams: at most 20, a test alert reaches them, and a mute is checked', async () => {
  const s = await start({ settings: { alerts: { on: false } } });
  const pages: Awaited<ReturnType<TestServer['live']>>[] = [];
  for (let i = 0; i < 21; i++) pages.push(await s.live());
  assert.deepEqual([pages[19].status, pages[20].status], [200, 503]);
  await s.send('notices/test', 'POST');
  await until('test alert', () => pages[0].named('notice').length === 1 && pages[19].named('notice').length === 1);
  assert.equal((await s.send('notices/mute', 'POST', { kind: 'weather', until: Date.now() + HOUR })).json.mutes.weather > Date.now(), true);
  assert.equal((await s.send('notices/mute', 'POST', { kind: 'nothing', until: 1 })).status, 404);
  assert.equal((await s.send('notices/nothing/dismiss', 'POST')).status, 404);
});
