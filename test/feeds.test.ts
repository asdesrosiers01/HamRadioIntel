// A source that sends the wrong thing with status 200 must not replace good data, and the user must get plain words.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { sleep, startServer, type Fixture, type TestServer } from './helpers.ts';

const servers: TestServer[] = [];
after(async () => { for (const s of servers) await s.stop(); });
async function start() {
  const clock = path.join(process.env.TEMP ?? process.env.TMPDIR ?? '/tmp', 'hri-clock-' + process.pid + '-' + servers.length);
  await writeFile(clock, '0');
  const s = await startServer({ env: { NODE_OPTIONS: '--import=' + pathToFileURL(path.resolve('test/clock.ts')).href, HRI_TEST_CLOCK: clock } });
  servers.push(s);
  let ms = 0;
  return { s, later: async (seconds: number) => { ms += seconds * 1000; await writeFile(clock, String(ms)); await sleep(20); } };
}
const now = new Date();
const iso = now.toISOString();
const geo = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'GOOD' }, geometry: { type: 'Point', coordinates: [1, 2] } }] };
const rss = (item: string) => '<?xml version="1.0"?><rss version="2.0"><channel><title>x</title>' + item + '</channel></rss>';
const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7), Buffer.from([0xff, 0xd9])]).toString('base64');

type Case = { path: string; ttl: number; good: Fixture; /** Part of the good answer. */ shows: RegExp };
const CASES: Case[] = [
  { path: 'quakes', ttl: 300, good: { match: 'earthquake.usgs.gov', body: geo }, shows: /GOOD/ },
  { path: 'nhc', ttl: 900, good: { match: 'CurrentStorms', body: { activeStorms: [{ id: 'GOOD' }] } }, shows: /GOOD/ },
  { path: 'radar', ttl: 300, good: { match: 'rainviewer', body: { host: 'https://GOOD', radar: { past: [{ time: 1, path: '/a' }], nowcast: [] } } }, shows: /GOOD/ },
  { path: 'sats/amateur', ttl: 7600, good: { match: 'celestrak', body: [{ OBJECT_NAME: 'GOOD', NORAD_CAT_ID: 1, MEAN_MOTION: 15 }] }, shows: /GOOD/ },
  { path: 'transmitters', ttl: 86400, good: { match: 'satnogs', body: [{ norad_cat_id: 1, description: 'GOOD', uplink_low: null, downlink_low: 1, mode: 'FM' }] }, shows: /GOOD/ },
  { path: 'eonet', ttl: 1800, good: { match: 'eonet', body: { events: [{ title: 'GOOD', categories: [{ id: 'x' }], link: '', geometry: [{ type: 'Point', coordinates: [1, 2], date: iso }] }] } }, shows: /GOOD/ },
  { path: 'gdacs', ttl: 900, good: { match: 'gdacs', body: rss('<item><title>GOOD</title><geo:Point><geo:lat>1</geo:lat><geo:long>2</geo:long></geo:Point></item>') }, shows: /GOOD/ },
  { path: 'buoys', ttl: 1200, good: { match: 'latest_obs', body: '#STN LAT LON\n#text deg deg\nGOOD1 1.0 2.0 2026 01 01 00 00 100 5 6 1 MM MM MM 1010 MM 10 11\n' }, shows: /GOOD1/ },
  { path: 'gibs', ttl: 1800, good: { match: 'WMTSCapabilities', body: '<Layers><Layer><ResourceURL template="https://x/best/GOOD/default/"/><Default>2026-01-01</Default><TileMatrixSet>Level8</TileMatrixSet></Layer>' }, shows: /GOOD/ },
  { path: 'mesh', ttl: 3600, good: { match: 'map.meshcore.io', body: [{ public_key: 'k', adv_name: 'GOOD', last_advert: iso, adv_lat: 1, adv_lon: 2, type: 1 }] }, shows: /GOOD/ },
  { path: 'pota', ttl: 60, good: { match: 'pota.app', body: [{ activator: 'GOOD', frequency: '14074', latitude: 1, longitude: 2, spotTime: iso }] }, shows: /GOOD/ },
  { path: 'dx', ttl: 60, good: { match: 'dxsummit', body: [{ dx_call: 'GOOD', de_call: 'N0CALL', frequency: 14074, time: iso, dx_latitude: 1, dx_longitude: 2 }] }, shows: /GOOD/ },
  { path: 'aurora', ttl: 300, good: { match: 'ovation', body: { 'Forecast Time': 'GOOD', coordinates: [[0, 0, 5]] } }, shows: /GOOD/ },
  { path: 'air?lat=40&lon=-98', ttl: 3600, good: { match: 'air-quality-api', body: Array.from({ length: 81 }, () => ({ current: { us_aqi: 4321, pm2_5: 1, carbon_monoxide: 2 } })) }, shows: /4321/ },
  { path: 'aircraft?lat=40&lon=-98&nm=100', ttl: 60, good: { match: 'adsb.lol', body: { ac: [{ hex: 'a', flight: 'GOOD', lat: 40, lon: -98 }] } }, shows: /GOOD/ },
  { path: 'geo/cables', ttl: 7 * 86400, good: { match: 'cable-geo', body: geo }, shows: /GOOD/ },
  { path: 'geo/cq', ttl: 30 * 86400, good: { match: 'cqzones', body: geo }, shows: /GOOD/ },
  { path: 'night.jpg', ttl: 90 * 86400, good: { match: 'Black_Marble', type: 'image/jpeg', bodyBase64: jpg }, shows: /\x07{50}/ },
];
const BAD: [string, Omit<Fixture, 'match'>][] = [
  ['a web page', { body: '<!doctype html><html><body>Down for maintenance</body></html>', type: 'text/html' }], ['nothing', { body: '' }], ['{}', { body: '{}' }], ['null', { body: 'null' }],
  ['[null]', { body: '[null]' }], ['a cut reply', { body: '[{"a":' }], ['status 503', { status: 503, body: 'busy' }],
];
const RAW = /undefined|reading '|is not a function|not iterable|Unexpected|in JSON|cannot read/i;

test('a bad reply never replaces good data', async () => {
  const { s, later } = await start();
  const wrong: string[] = [];
  await s.setFixtures(CASES.map((c) => c.good));
  for (const c of CASES) { const r = await s.raw('GET', c.path); assert.equal(r.status, 200, c.path + ' ' + r.body.slice(0, 200)); assert.match(r.body, c.shows, c.path); }
  for (const [name, bad] of BAD) {
    await s.setFixtures(CASES.map((c) => ({ ...bad, match: c.good.match })));
    // The longest first would age the short ones too, so each step is as long as the longest.
    await later(91 * 86400);
    for (const c of CASES) { if (/^(mesh|aircraft)/.test(c.path)) continue; const r = await s.raw('GET', c.path); if (r.status !== 200 || !c.shows.test(r.body)) wrong.push(c.path + ' after ' + name + ': ' + r.status + ' ' + r.body.slice(0, 90)); }
  }
  assert.deepEqual(wrong, []);
});
test('old aircraft positions are not shown as current, and the other source is asked', async () => {
  const { s, later } = await start();
  const p = 'aircraft?lat=40&lon=-98&nm=100';
  await s.setFixtures([{ match: 'adsb.lol', body: { ac: [{ hex: 'a', flight: 'OLD', lat: 40, lon: -98 }] } }]);
  assert.match((await s.raw('GET', p)).body, /OLD/);
  await s.setFixtures([{ match: 'adsb.lol', down: true }, { match: 'opensky', body: { states: [['b', 'NEW', '', 0, 0, -98, 40, 1000, false, 100, 90]] } }]);
  await later(600);
  assert.match((await s.raw('GET', p)).body, /OpenSky.*NEW/);
  await s.setFixtures([]);
  await later(600);
  assert.equal((await s.raw('GET', p)).status, 502);
});
test('with only bad replies the answer is an error in plain words, and the rest still works', async () => {
  const { s, later } = await start();
  const wrong: string[] = [];
  for (const [name, bad] of BAD) {
    await s.setFixtures([{ ...bad, match: 'http' }]);
    await later(3 * 3600);
    for (const c of CASES) { const r = await s.raw('GET', c.path); if (r.status !== 502 || RAW.test(r.json?.error ?? r.body)) wrong.push(c.path + ' with ' + name + ': ' + r.status + ' ' + r.body.slice(0, 110)); }
    for (const p of ['geo/lanes', 'geo/muf', 'summits', 'repeaters', 'ducting', 'drap', 'soundings', 'fleet', 'alerts', 'coverage?band=2m', 'reach']) { const r = await s.raw('GET', p); if (r.status !== 502 || RAW.test(r.json?.error ?? r.body)) wrong.push(p + ' with ' + name + ': ' + r.status + ' ' + r.body.slice(0, 110)); }
    for (const p of ['solar', 'prop/grid?band=20m', 'prop/outlook', 'news', 'config', 'notices']) { const r = await s.raw('GET', p); if (r.status !== 200) wrong.push(p + ' with ' + name + ': ' + r.status + ' ' + r.body.slice(0, 110)); }
  }
  assert.deepEqual(wrong, []);
});
