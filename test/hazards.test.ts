// Lightning, smoke and heat spots, with made-up images and files.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { PNG } from 'pngjs';
import { MILE, lightningLine, type LightningReply } from '../shared/features/hazards.ts';
import { D, destination, type LatLon } from '../shared/geo.ts';
import type { Finding } from '../shared/notices.ts';
import { boxFor, covered, findings, frameTime, nearest, newestTime, readImage, type Box } from '../server/features/hazards/lightning.ts';
import { passTime, readHeat, recent } from '../server/features/hazards/heat.ts';
import { dayOfYear, pickFrame, readFrames, readKml } from '../server/features/hazards/smoke.ts';
import { emptyState, step, type EngineSettings } from '../server/notices/engine.ts';
import { STATION, assertPrivate, startServer, until, type Fixture, type StartOptions, type TestServer } from './helpers.ts';

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const EARTH_M = 6378137;
const servers: TestServer[] = [];
const start = async (o?: StartOptions) => { const s = await startServer(o); servers.push(s); return s; };
after(async () => { for (const s of servers) await s.stop(); });

// --- Lightning --------------------------------------------------------------------------------------
const limits = { miles: 25, closeMiles: 10, clearMinutes: 60 };
const round = (p: LatLon) => ({ lat: Math.round(p.lat * 10) / 10, lon: Math.round(p.lon * 10) / 10 });
/** An image of this square with coloured pixels at these places, as base64. */
function image(box: Box, cells: LatLon[]): string {
  const p = new PNG({ width: box.size, height: box.size });
  p.data.fill(0);
  const px = (2 * box.half) / box.size;
  for (const c of cells) {
    const i = Math.floor((c.lon * D * EARTH_M - (box.x - box.half)) / px);
    const j = Math.floor((box.y + box.half - EARTH_M * Math.asinh(Math.tan(c.lat * D))) / px);
    assert.ok(i >= 0 && j >= 0 && i < box.size && j < box.size, 'the square reaches this place');
    p.data.set([255, 164, 0, 255], (j * box.size + i) * 4);
  }
  return PNG.sync.write(p).toString('base64');
}
const look = (here: LatLon, miles: number, bearing: number) => {
  const box = boxFor(round(here), limits.miles * MILE + 15);
  return nearest(readImage(image(box, [destination(here, bearing, miles * MILE)]), box.size), box, here)!;
};
test('a cell 24 miles away alerts and one at 26 miles does not, in every direction and latitude', () => {
  for (const lat of [25, 40, 60, -20]) for (let b = 0; b < 360; b += 45) {
    const here = { lat: lat + 0.0449, lon: -97.8551 };
    const [inside, outside] = [look(here, 24, b), look(here, 26, b)];
    assert.ok(Math.abs(inside.miles - 24) < 0.6 && Math.abs(outside.miles - 26) < 0.6, lat + ': ' + inside.miles + ', ' + outside.miles);
    assert.ok(Math.abs(((inside.bearing - b + 540) % 360) - 180) < 3, 'bearing ' + b + ' read as ' + inside.bearing);
    assert.equal(findings(inside, 0, limits, 0).length, 1);
    assert.equal(findings(outside, 0, limits, 0).length, 0);
  }
});
test('the words of the alert', () => {
  const t = new Date(2026, 5, 1, 14, 15).getTime();
  const [f] = findings({ lat: 0, lon: 0, miles: 18.2, bearing: 224 }, t, limits, t + 20 * MIN);
  assert.equal(f.body, 'Lightning about 18 miles southwest at 14:15. This can be 15 to 30 minutes behind. Not a safety warning.');
  assert.deepEqual([f.key, f.rank, f.level], ['near', 1, 'urgent']);
  assert.match(findings({ lat: 0, lon: 0, miles: 0.2, bearing: 0 }, t, limits, t)[0].title, /at or near your station/);
});
test('a blank image has no lightning; anything that is not a whole, clear image is refused', () => {
  const box = boxFor({ lat: 40, lon: -100 }, 55);
  const good = image(box, []);
  assert.equal(nearest(readImage(good, box.size), box, { lat: 40, lon: -100 }), null);
  const b64 = (b: string | Buffer) => Buffer.from(b).toString('base64');
  const bytes = Buffer.from(good, 'base64');
  const woven = Buffer.from(bytes);
  woven[28] = 1;
  assert.throws(() => readImage(b64(woven), box.size), /form that is not used/, 'interlaced: refused before it is unpacked');
  const solid = new PNG({ width: box.size, height: box.size });
  solid.data.fill(255);
  for (const [name, bad] of Object.entries({
    empty: '', xml: b64('<?xml version="1.0"?><ServiceExceptionReport><ServiceException>Bad time</ServiceException></ServiceExceptionReport>'), html: b64('<html>' + 'x'.repeat(200)),
    half: b64(bytes.subarray(0, bytes.length >> 1)), 'without its end': b64(bytes.subarray(0, bytes.length - 12)), 'header only': b64(bytes.subarray(0, 33)), solid: PNG.sync.write(solid).toString('base64'),
    'other size': image({ ...box, size: box.size + 1 }, []),
  })) assert.throws(() => readImage(bad, box.size), Error, name);
});
test('coming closer alerts again; 59 minutes clear keeps the alert, 60 ends it', () => {
  const s: EngineSettings = { on: true, quietOn: false, quietFrom: '22:00', quietTo: '07:00', through: [], maxPerHour: 6, kinds: ['lightning'] };
  const at = (miles: number, now: number) => findings({ lat: 0, lon: 0, miles, bearing: 0 }, now, limits, now);
  let state = emptyState();
  const run = (m: number, f: (now: number) => Finding[] | null) => {
    const now = Date.UTC(2026, 5, 1) + m * MIN;
    const found = f(now);
    const r = step(state, [{ kind: 'lightning', verdict: found ? { state: 'ok', findings: found } : { state: 'unknown', reason: 'down' }, clearMinutes: 60 }], s, now);
    state = JSON.parse(JSON.stringify(r.state));
    return r.popups.length;
  };
  assert.deepEqual([run(0, (n) => at(20, n)), run(15, (n) => at(19, n)), run(30, (n) => at(8, n)), run(45, (n) => at(20, n))], [1, 0, 1, 0]);
  run(104, () => []);
  assert.equal(state.active.length, 1, '59 minutes');
  run(105, () => []);
  assert.equal(state.active.length, 0, '60 minutes');
  // Hours without data, then one clear check: that is not yet an hour of clear data.
  run(200, (n) => at(20, n));
  for (let m = 215; m < 800; m += 15) run(m, () => null);
  run(800, () => []);
  assert.equal(state.active.length, 1, 'a long gap does not end it');
});
test('the newest time is read from a list, a range, or a mix', () => {
  const t = Date.parse('2026-12-24T03:30:00Z');
  assert.equal(newestTime('2026-12-24T03:00:00.000Z,2026-12-24T03:30:00.000Z, 2026-12-24T03:15:00.000Z'), t);
  assert.equal(newestTime('2026-12-24T00:00:00Z/2026-12-24T03:30:00Z/PT15M'), t);
  assert.equal(newestTime('2026-12-24T00:00:00Z/2026-12-24T03:40:00Z/PT15M'), t, 'the last whole step');
  assert.equal(newestTime('2026-12-24T01:00:00Z,2026-12-24T03:00:00Z/2026-12-24T03:30:00Z/PT15M,broken'), t);
  for (const bad of ['', 'current', '/', '//']) assert.ok(Number.isNaN(newestTime(bad)), bad);
  assert.equal(frameTime(caps('2026-12-24T03:30:00.000Z')), t);
  for (const bad of ['', '<html></html>', '<ServiceExceptionReport/>', caps('')]) assert.throws(() => frameTime(bad));
});
test('coverage runs from 110 E eastward to 0', () => {
  for (const [lat, lon, yes] of [[40, -100, true], [35, 139, true], [-18, 178, true], [51, -0.1, true], [48, 11, false], [-34, 151, false], [82, -60, false], [10, 109, false]] as const) assert.equal(covered({ lat, lon }), yes, lat + ', ' + lon);
});

const caps = (time: string) => '<?xml version="1.0"?><WMS_Capabilities version="1.3.0"><Capability><Layer><Title>x</Title><Layer queryable="1"><Name>other</Name><Dimension name="time" default="">2030-01-01T00:00:00Z</Dimension></Layer>'
  + '<Layer queryable="1"><Name>ldn_lightning_strike_density</Name><Dimension name="time" default="2020-01-01T00:00:00Z" units="ISO8601" nearestValue="1">' + time + '</Dimension></Layer></Layer></Capability></WMS_Capabilities>';
const times = (minutesOld: number): Fixture => ({ match: 'request=GetCapabilities', type: 'text/xml', body: caps(new Date(Date.now() - minutesOld * MIN).toISOString()) });
const stationBox = boxFor(round(STATION), 25 * MILE + 15);
const map = (...cells: LatLon[]): Fixture => ({ match: 'request=GetMap', type: 'image/png', bodyBase64: image(stationBox, cells) });
const only = { alerts: { quietOn: false }, weather: { on: false }, flare: { on: false }, aurora: { on: false }, passes: { on: false } };
const rule = async (s: TestServer) => (await s.get('notices')).rules.find((r: any) => r.kind === 'lightning');

test('lightning reaches an open page, and only the rounded location leaves the computer', async () => {
  const s = await start({ settings: only, fixtures: [times(20), map(destination(STATION, 225, 18 * MILE))] });
  const page = await s.live();
  await until('an alert', () => page.named('notice').length === 1);
  assert.match(page.named('notice')[0].body, /^Lightning about 18 miles southwest at /);
  const r = await s.get<LightningReply>('hazards/lightning');
  assert.deepEqual([r.state, Math.round(r.near!.miles), r.stale], ['ok', 18, false]);
  assert.ok(Math.abs(r.near!.bearing - 225) < 3, 'bearing ' + r.near!.bearing);
  const maps = (await s.requests()).filter((u) => u.includes('GetMap'));
  assert.equal(maps.length, 1, 'one image');
  const [x0, y0, x1, y1] = new URL(maps[0]).searchParams.get('bbox')!.split(',').map(Number);
  assert.equal(((x0 + x1) / 2 / EARTH_M / D).toFixed(4), '-97.9000');
  assert.equal((Math.atan(Math.sinh((y0 + y1) / 2 / EARTH_M)) / D).toFixed(4), '41.2000');
  await assertPrivate(s);
});
test('faults of the lightning source are "could not check", with the last good time and the reason', async () => {
  const state = async (...fixtures: Fixture[]) => {
    const s = await start({ settings: only, fixtures });
    await s.live();
    await until('checked', async () => (await rule(s)).state !== 'waiting');
    const [r, l] = [await rule(s), await s.get<LightningReply>('hazards/lightning')];
    assert.equal(l.state, r.state);
    return [r.state, r.reason, lightningLine(l, 25, Date.now())];
  };
  const xml: Fixture = { match: 'request=GetMap', type: 'text/xml', body: '<ServiceExceptionReport><ServiceException>No such time</ServiceException></ServiceExceptionReport>' };
  const cut = { ...map(), bodyBase64: Buffer.from(map().bodyBase64!, 'base64').subarray(0, 60).toString('base64') };
  const all = await Promise.all([state(times(20), map()), state(times(46), map()), state(times(20), xml), state(times(20), { match: 'GetMap', body: '<html>Maintenance</html>' }), state(times(20), cut), state(times(20), { match: 'GetMap', status: 500 }), state({ match: 'GetCap', body: '<html></html>' }, map()), state(times(-30), map()), state({ match: 'nowcoast', down: true })]);
  assert.deepEqual(all.map((a) => a[0]), ['ok', ...Array(8).fill('unknown')]);
  assert.match(all[0][2], /no strikes seen within 25 miles/);
  assert.equal(all[1][1], 'the newest image is 46 minutes old');
  for (const a of all.slice(1)) { assert.match(a[2], /^Lightning: could not be checked \(.+\)$/); assert.doesNotMatch(a[2], /none|no strikes/); }

  // Good at first, then too strict a limit for the same image.
  const s = await start({ settings: only, fixtures: [times(30), map()] });
  const good = await s.get<LightningReply>('hazards/lightning');
  assert.equal(good.state, 'ok');
  await s.send('settings/hazards', 'PUT', { maxFrameMinutes: 20 });
  const bad = await s.get<LightningReply>('hazards/lightning');
  assert.deepEqual([bad.state, bad.checkedAt! >= good.checkedAt!], ['unknown', true]);
  const noon = new Date(2026, 5, 1, 13, 50).getTime();
  assert.equal(lightningLine({ ...bad, checkedAt: noon }, 25, noon + HOUR), 'Lightning: could not be checked since 13:50 (the newest image is 30 minutes old)');
});
test('outside the coverage the check is off, and before the station is entered nothing about it is sent', async () => {
  const s = await start({ settings: only, station: { lat: 48.1, lon: 11.5 }, fixtures: [times(20)] });
  await s.live();
  await until('off', async () => (await rule(s)).state === 'off');
  assert.match((await rule(s)).reason, /Outside the coverage/);
  const none = await start({ config: null, fixtures: [times(20)] });
  const r = await none.get<LightningReply>('hazards/lightning');
  assert.deepEqual([r.state, typeof r.time], ['off', 'number']);
  assert.ok(![...await s.requests(), ...await none.requests()].some((u) => u.includes('GetMap')));
});
test('at the date line, lightning on the other side is seen', async () => {
  const here = { lat: -17.02, lon: 179.98 };
  const box = boxFor(round(here), 25 * MILE + 15);
  const cell = destination(here, 90, 12 * MILE);
  assert.ok(cell.lon < 0);
  const s = await start({ settings: only, station: here, fixtures: [times(20), { match: 'bbox=-', type: 'image/png', bodyBase64: image({ ...box, x: box.x - 2 * Math.PI * EARTH_M }, [cell]) }, { match: 'GetMap', bodyBase64: image(box, []) }] });
  const r = await s.get<LightningReply>('hazards/lightning');
  assert.deepEqual([r.state, r.near && Math.round(r.near.miles), r.near && Math.round(r.near.bearing / 10)], ['ok', 12, 9]);
});

// --- Forecast smoke ---------------------------------------------------------------------------------
const frames = (from: number, n: number, issued: number, area = 'conus') => Array.from({ length: n }, (_, i) => ({ attributes: { idp_validtime: from + i * HOUR, idp_validendtime: from + (i + 1) * HOUR, idp_issueddate: issued, idp_subset: area } }));
test('forecast smoke: the frame of this hour, its issue time, and an error when all are past', async () => {
  const t0 = Date.UTC(2026, 5, 1, 6);
  const f = readFrames({ features: [...frames(t0, 48, t0 - 3 * HOUR), ...frames(t0, 5, t0 - 27 * HOUR, 'alaska')] });
  assert.deepEqual(pickFrame(f, t0 + 10.2 * HOUR), { time: t0 + 10.5 * HOUR, issued: t0 - 3 * HOUR, frames: 48, missing: ['alaska'] });
  assert.equal(pickFrame(f, t0 + 2.9 * HOUR).issued, t0 - 27 * HOUR, 'the older of the two');
  assert.throws(() => pickFrame(f, t0 + 60 * HOUR), /^Error: The smoke forecast has run out$/);
  assert.throws(() => pickFrame(f, t0 - 5 * HOUR), /does not cover/);
  for (const bad of [null, {}, { error: { code: 500 } }, { features: [] }, { features: [null, { attributes: { idp_validtime: 'x' } }] }]) assert.throws(() => readFrames(bad));
  const hour = Math.floor(Date.now() / HOUR) * HOUR;
  const [good, past, broken] = await Promise.all([{ features: frames(hour - 5 * HOUR, 40, hour - DAY) }, { features: frames(hour - 60 * HOUR, 40, hour - 63 * HOUR) }, { error: { code: 500 } }].map((body) => start({ settings: only, fixtures: [{ match: 'ndgd_smoke', body }] })));
  assert.equal((await good.get('hazards/smoke')).issued, hour - DAY);
  await assert.rejects(past.get('hazards/smoke'), /502 The smoke forecast has run out/);
  await assert.rejects(broken.get('hazards/smoke'), /could not be read/);
});

// --- Satellite smoke --------------------------------------------------------------------------------
const mark = (density: string, start = '2026358 1300UTC', at = -90) => '<Placemark><description><![CDATA[<div>Start Time: ' + start + '<br>End Time: 2026358 1600UTC<br>Density: ' + density + '<br>Satellite: GOES-EAST</div>]]></description>'
  + '<Polygon><outerBoundaryIs><LinearRing><coordinates>\n' + [[at, 40], [at + 1, 40], [at + 1, 41], [at, 40]].map((c) => c.join() + ',0').join('\n ') + '\n</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>';
const kml = (...marks: string[]) => '<?xml version="1.0"?><kml xmlns="x"><Document><name>x</name><Folder><name>Overlay</name></Folder>' + marks.map((m) => '<Folder><name>Smoke</name>' + m + '</Folder>').join('') + '</Document></kml>\n';
test('satellite smoke: times by day of year, three densities, and damaged files', () => {
  assert.equal(dayOfYear('2026358 1300UTC'), Date.UTC(2026, 11, 24, 13));
  assert.equal(dayOfYear('2028060 0005UTC'), Date.UTC(2028, 1, 29, 0, 5));
  for (const bad of ['', '2026000 1300UTC', '2026358 2500UTC', '2026-12-24']) assert.equal(dayOfYear(bad), null, bad);
  const f = readKml(kml(mark('Light') + mark('Medium'), mark('Heavy')));
  assert.deepEqual(f.map((x) => x.properties.density), ['Light', 'Medium', 'Heavy']);
  assert.deepEqual([f[0].geometry.coordinates[0].length, f[0].properties.satellite, f[0].properties.end - f[0].properties.start], [4, 'GOES-EAST', 3 * HOUR]);
  assert.deepEqual(readKml(kml()), [], 'a day without smoke');
  assert.equal(readKml(kml(mark('Light') + mark('Light', 'soon'))).length, 1);
  for (const bad of ['', '<html></html>', kml(mark('Light')).slice(0, -20), kml(mark('Thick'))]) assert.throws(() => readKml(bad));
});
test("satellite smoke: today's file may be missing, and both days are joined", async () => {
  const name = (t: number) => 'hms_smoke' + new Date(t).toISOString().slice(0, 10).replaceAll('-', '');
  const [today, before] = [name(Date.now()), name(Date.now() - DAY)];
  const yesterday: Fixture = { match: before, body: kml(mark('Heavy')) };
  const run = async (...fixtures: Fixture[]) => (await start({ settings: only, fixtures })).raw('GET', 'hazards/hms');
  const [alone, both, broken, none] = await Promise.all([run(yesterday, { match: today, status: 404 }), run(yesterday, { match: today, body: kml(mark('Light')) }), run(yesterday, { match: today, status: 500 }), run({ match: 'hms_smoke', status: 404 })]);
  assert.deepEqual([alone.json.features.length, alone.json.stale, alone.json.day.replaceAll('-', '')], [1, false, before.slice(9)]);
  assert.deepEqual([both.json.features.map((f: any) => f.properties.density), both.json.day.replaceAll('-', '')], [['Light', 'Heavy'], today.slice(9)]);
  assert.deepEqual([broken.json.features.length, broken.json.stale], [1, true]);
  assert.equal(none.status, 502);
});

// --- Heat spots -------------------------------------------------------------------------------------
const HEAD = 'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight';
const row = (t: number, lat = 41) => { const d = new Date(t).toISOString(); return lat + ',-98,300,0.4,0.4,' + d.slice(0, 10) + ',' + Number(d.slice(11, 13) + d.slice(14, 16)) + ',N20,nominal,2.0NRT,280,1.4,N'; };
test('heat spots: old rows are dropped, short times are read, and a changed file is an error', async () => {
  assert.equal(passTime('2026-12-24', '45'), Date.UTC(2026, 11, 24, 0, 45));
  assert.equal(passTime('2026-12-24', '0'), Date.UTC(2026, 11, 24));
  assert.equal(passTime('2026-12-24', '1307'), Date.UTC(2026, 11, 24, 13, 7));
  for (const bad of ['2460', '99', 'x', '-1']) assert.ok(Number.isNaN(passTime('2026-12-24', bad)), bad);
  const now = Math.floor(Date.now() / MIN) * MIN;
  const all = readHeat([HEAD, row(now - HOUR), row(now - 23 * HOUR), row(now - 30 * HOUR), ',,,', '41,-98,300'].join('\r\n'));
  assert.deepEqual([all.length, recent(all, 24, now).spots.length, recent(all, 48, now).spots.length, all[0].time], [3, 2, 3, now - HOUR]);
  assert.throws(() => recent(all, 24, now + 60 * HOUR), /hours old/, 'a file that stopped is not "no heat"');
  for (const bad of ['', HEAD, '<html></html>', HEAD.replace('acq_time', 'time') + '\n' + row(now)]) assert.throws(() => readHeat(bad));
  assert.equal(readHeat('daynight,frp,confidence,acq_time,acq_date,longitude,latitude\nD,2,low,5,2026-12-24,-98,41')[0].lat, 41, 'columns are found by name');
  const [good, bad] = await Promise.all([[HEAD, row(now - HOUR), row(now - 30 * HOUR)].join('\n'), 'a,b,c\n1,2,3'].map((body) => start({ settings: only, fixtures: [{ match: 'J1_VIIRS', body }] })));
  assert.equal((await good.get('hazards/heat')).spots.length, 1);
  await good.send('settings/hazards', 'PUT', { heatHours: 48 });
  assert.equal((await good.get('hazards/heat')).spots.length, 2, 'the setting works at once');
  await assert.rejects(bad.get('hazards/heat'), /502 .*new form/);
});
test('on the map, a source that failed is not an empty sky', async () => {
  const { createServer } = await import('vite');
  Object.assign(globalThis, { innerWidth: 1200, localStorage: { getItem: () => null, setItem() {} } });
  const vite = await createServer({ server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
  const realFetch = globalThis.fetch;
  try {
    await vite.ssrLoadModule('/src/map/layers.ts');
    const { feature } = await vite.ssrLoadModule('/src/features/hazards/index.ts') as typeof import('../src/features/hazards/index.ts');
    const { statusOf } = await vite.ssrLoadModule('/src/map/kit.ts') as typeof import('../src/map/kit.ts');
    (await vite.ssrLoadModule('/src/store.ts')).setState({ station: STATION, settings: { hazards: { maxFrameMinutes: 45 } } });
    let reply: object = {};
    globalThis.fetch = async () => new Response(JSON.stringify(reply));
    const sources = new Map<string, any>();
    const heard = new Set<(e: any) => void>();
    let added = 0;
    const map: any = { addSource: (id: string, s: any) => { added++; sources.set(id, { ...s, setData() {} }); }, getSource: (id: string) => sources.get(id), removeSource: (id: string) => sources.delete(id), addLayer() {}, getLayer: () => false, removeLayer() {},
      on: (_: string, f: any) => heard.add(f), off: (_: string, f: any) => heard.delete(f) };
    const make = (id: string) => feature.layers!.find((l) => l.id === id)!.make(map, id);

    const l = make('lightning');
    reply = { state: 'ok', reason: '', time: Date.now() - 20 * MIN };
    assert.match(String(await l.update()), /^Strikes /);
    await l.update();
    assert.equal(added, 1, 'the same image is not loaded twice');
    for (const f of heard) f({ sourceId: 'other' });
    await l.update();
    assert.equal(added, 1);
    for (const f of heard) f({ sourceId: 'lightning' });
    await l.update();
    assert.equal(added, 2, 'after a failed image it is asked for again');
    reply = { ...reply, state: 'unknown', reason: 'the server did not send an image' };
    await assert.rejects(l.update(), /did not send an image/);
    assert.equal(sources.has('lightning'), false);
    l.remove();
    assert.equal(heard.size, 0);

    const hms = make('hms');
    reply = { features: [], day: '2026-06-01', stale: true };
    await assert.rejects(hms.update(), /newest smoke map could not be read/);
    reply = { features: [], day: '2026-06-01', stale: false };
    assert.equal(statusOf(await hms.update()).state, 'empty');
    const heat = make('hotspots');
    reply = { spots: [{ lat: 40, lon: -100, time: Date.now(), confidence: '', mw: null, daylight: true }], newest: Date.now(), stale: true };
    assert.equal(statusOf(await heat.update()).state, 'partial');
  } finally { globalThis.fetch = realFetch; await vite.close(); }
});
test('sources that do not allow this use are never asked', async () => {
  const s = await start({ settings: only });
  await s.live();
  for (const p of ['lightning', 'smoke', 'hms', 'heat']) await s.raw('GET', 'hazards/' + p);
  const all = await s.requests();
  assert.ok(all.length >= 4);
  assert.ok(!all.some((u) => /blitzortung|poweroutage|odin/i.test(u)));
});
