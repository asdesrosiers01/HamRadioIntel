import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import * as astro from '../shared/astro.ts';
import { section } from '../shared/features/astro.ts';
import { D } from '../shared/geo.ts';
import { defaultsOf, parseSection } from '../shared/sections.ts';
import { startServer } from './helpers.ts';

const A = { lat: 40, lon: -90 };
const B = { lat: 50, lon: 10 };
const at = (s: string) => Date.parse(s + 'Z');
const near = (got: number, want: number, tol: number, what = '') => assert.ok(Math.abs(got - want) <= tol, what + ' got ' + got + ', expected ' + want + ' within ' + tol);
const shower = (name: string) => astro.SHOWERS.find((s) => s.name === name)!;

test('moon elevation as seen from the ground', () => {
  for (const [p, hour, want] of [[A, '05', 9.34], [A, '17', 0.22], [A, '20', 33.81], [B, '10', 0.78], [B, '17', 52.96]] as const)
    near(astro.moonElevation(p, at('2027-01-15T' + hour + ':00')), want, 0.15, hour + ' UT');
});
test('windows with the moon up at both stations', () => {
  for (const [el, start, end] of [[0, '15T16:59', '16T00:24'], [5, '15T17:27', '15T23:49'], [10, '15T17:54', '15T23:16']] as const) {
    const w = astro.moonWindows(A, B, at('2027-01-15T00:00'), 168, el)[0];
    near(w.start, at('2027-01-' + start), 120000, el + ' start');
    near(w.end, at('2027-01-' + end), 120000, el + ' end');
    assert.ok(w.max[0] > el && w.max[1] > el && !w.cut);
  }
  assert.equal(astro.moonWindows(A, B, at('2027-01-15T20:00'), 168, 5)[0].start, at('2027-01-15T20:00'), 'one that is open starts now');
  const last = astro.moonWindows(A, B, at('2027-01-15T00:00'), 20, 5);
  assert.equal(last.length, 1);
  near(last[0].end, at('2027-01-15T23:49'), 120000, 'the end after the last hour searched');
});
test('the search ends where the moon is always up or always down, and the text is right', () => {
  const pole = { lat: 89, lon: 0 };
  let up = 0;
  let down = 0;
  for (let d = 0; d < 28; d++) {
    const from = at('2027-01-01T00:00') + d * 86400000;
    const { windows, seen } = astro.moonPlan(pole, null, from, 168, 5);
    if (!windows.length) { down++; assert.equal(astro.noWindowText(seen, 5), 'The moon does not reach 5° at your station in the next 7 days.'); }
    const last = windows.at(-1);
    if (last?.cut) { up++; assert.equal(last.end, from + 192 * 3600000, 'one day after the 7 days'); }
  }
  assert.ok(up > 0 && down > 0, up + ' up, ' + down + ' down');
  assert.match(astro.noWindowText([true, false], 5), /at the partner/);
  assert.equal(astro.noWindowText([true, true], 5), 'The moon is not up at both stations in the next 7 days.');
  // The far side of the Earth never has the moon up at the same time, at 45 degrees.
  const far = astro.moonPlan({ lat: 0, lon: 0 }, { lat: 0, lon: 180 }, at('2027-01-15T00:00'), 168, 45);
  assert.deepEqual([far.windows, far.seen], [[], [true, true]]);
});
test('losses, echo time and Doppler', () => {
  for (const [mhz, db] of [[50, 242.9], [144, 252.1], [432, 261.6]]) near(astro.pathLossDb(mhz, 384400), db, 0.1);
  for (const [km, db, s] of [[356903, 0, 2.38], [384400, 1.29, 2.56], [406700, 2.27, 2.71]]) { near(astro.distanceLossDb(km), db, 0.005); near(astro.echoSeconds(km), s, 0.005); }
  near(astro.dopplerHz(A, A, at('2027-01-15T16:00'), 144), 361, 6);
  near(astro.dopplerHz(A, A, at('2027-01-15T05:00'), 144), -258, 6);
});
test('noise notes', () => {
  near(astro.galacticLat(266.405, -28.936), 0, 0.005);
  assert.ok(astro.noisySky(270, -28, 15));
  near(astro.galacticLat(86.405, 28.936), 0, 0.005);
  assert.ok(!astro.noisySky(86.405, 28.936, 15), 'the other side of the sky is quiet');
  // New moon on 2027-01-07, full on 2027-01-22.
  assert.ok(astro.sunClose(at('2027-01-07T20:00'), 15) && !astro.sunClose(at('2027-01-22T12:00'), 45));
  const noisy = Array.from({ length: 28 }, (_, d) => astro.skyNoiseHigh(at('2027-01-01T00:00') + d * 86400000, 15)).filter(Boolean).length;
  assert.ok(noisy >= 1 && noisy <= 5, noisy + ' of 28 days');
});
test('solar longitude and shower peaks', () => {
  near(astro.solarLongitude(at('2027-01-15T00:00')), 294.209, 0.02);
  for (const [name, t] of [['Quadrantids', '01-04T03:25'], ['Leonids', '11-18T06:00'], ['Geminids', '12-14T20:00'], ['Ursids', '12-23T04:00'], ['Perseids', '08-13T09:00']])
    near(astro.peakTime(shower(name), 2027), at('2027-' + t), 3600000, name);
  // Dates of Table 5.
  for (const [name, day] of [['April Lyrids', '04-23'], ['eta Aquariids', '05-06'], ['Daytime Arietids', '06-08'], ['Southern delta Aquariids', '07-31'], ['Orionids', '10-22']])
    near(astro.peakTime(shower(name), 2027), at('2027-' + day + 'T12:00'), 86400000, name);
  for (const s of astro.SHOWERS) for (let y = 2020; y < 2050; y++) assert.equal(new Date(astro.peakTime(s, y)).getUTCFullYear(), y, s.name);
});
test('the Geminid radiant', () => {
  for (const [hour, el] of [['00', 1.9], ['08', 82.97], ['18', -12.29]] as const) near(astro.radiant(A, shower('Geminids'), at('2027-12-14T' + hour + ':00')).el, el, 0.2, hour);
});
test('which showers are active, coming and next', () => {
  const active = (t: string) => astro.showersAt(at(t), 14).active.map((x) => x.shower.name);
  for (const t of ['2026-12-28T00:00', '2026-12-30T12:00', '2027-01-05T12:00', '2027-01-12T23:00', '2027-12-30T12:00']) assert.deepEqual(active(t), ['Quadrantids'], t);
  assert.deepEqual([active('2027-01-13T00:00'), active('2027-01-20T12:00')], [[], []]);
  const dec = astro.showersAt(at('2026-12-30T12:00'), 14);
  near(dec.active[0].peak, at('2027-01-04T03:25'), 3600000);
  assert.deepEqual(astro.seasonNotes(dec.active[0]), []);
  assert.equal(dec.next!.shower.name, 'April Lyrids');
  const end = astro.showersAt(at('2027-12-30T12:00'), 14);
  assert.deepEqual(astro.seasonNotes(end.active[0]), ['Calculated by this program from the 2027 calendar']);
  const june = astro.showersAt(at('2027-07-10T00:00'), 60);
  assert.deepEqual([june.active, june.soon.map((x) => x.shower.name)], [[], ['Southern delta Aquariids', 'Perseids']]);
  const nov = astro.showersAt(at('2027-11-10T00:00'), 14).active.find((x) => x.shower.name === 'Leonids')!;
  assert.match(astro.seasonNotes(nov)[0], /Nov 17 about 22 UT and Nov 20 about 04 UT/);
});
test('grids and settings: wrong input is refused or takes the default', () => {
  for (const g of ['', ' ', 'AA', 'ZZ99', 'AA0', 'AA00zz', '<b>', null, undefined, 7, {}]) assert.equal(astro.gridPlace(g), null, String(g));
  for (const g of ['AA00', ' aa00 ', 'JJ00aa', 'JJ00aa00']) assert.ok(astro.gridPlace(g), g);
  assert.deepEqual(defaultsOf(section), { partnerGrid: '', moonMinEl: 5, galacticDeg: 15, sunDeg: 15, showerDays: 3, upcomingDays: 14 });
  assert.equal(parseSection(section, { moonMinEl: 'x', sunDeg: 400, showerDays: null, upcomingDays: 7 }, 'lenient').warnings.length, 3);
  for (const bad of [{ moonMinEl: -1 }, { partnerGrid: 'AA00aa000' }, { upcomingDays: 61 }]) assert.throws(() => parseSection(section, bad, 'strict'));
  assert.deepEqual(astro.moonWindows({ lat: NaN, lon: 0 }, null, at('2027-01-15T00:00'), 168, 5), []);
  assert.deepEqual(astro.moonWindows(A, null, NaN, 168, 5), []);
  // The same place, the opposite place and the pole have a middle too.
  for (const p of [A, { lat: -40, lon: 90 }, { lat: 90, lon: 0 }]) { const m = astro.midpoint(A, p); assert.ok(Math.abs(m.lat) <= 90 && Number.isFinite(m.lon)); }
  near(Math.sin(astro.midpoint({ lat: 0, lon: 170 }, { lat: 0, lon: -170 }).lon * D), 0, 1e-6, 'across the date line');
});

test('the panels say the right things', async () => {
  Object.assign(globalThis, { innerWidth: 1200, localStorage: { getItem: () => null, setItem() {} } });
  // The store gives React no state for rendering on a server, which this test does, so it is added here.
  const plugin = { name: 'store-snapshot', transform: (code: string, id: string) => (id.endsWith('/src/store.ts') ? code.replace('() => pick(state))', '() => pick(state), () => pick(state))') : undefined) };
  const vite = await createServer({ plugins: [plugin], server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
  after(() => vite.close());
  const { feature } = await vite.ssrLoadModule('/src/features/astro/index.ts') as typeof import('../src/features/astro/index.ts');
  const { setState } = await vite.ssrLoadModule('/src/store.ts') as typeof import('../src/store.ts');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const realNow = Date.now;
  const realFetch = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = (async () => { asked++; throw new Error('No network'); }) as typeof fetch;
  const show = (title: string, t: string, set: object = {}, station = A) => {
    Date.now = () => at(t);
    setState({ station: station as any, settings: { astro: { ...defaultsOf(section), ...set } } });
    const { View } = feature.panels!.find((p) => p.title === title)!;
    return renderToStaticMarkup(createElement(View)).replace(/&#x27;/g, "'");
  };
  try {
    const both = show('Moonbounce', '2027-01-15T20:00', { partnerGrid: 'JO50' });
    assert.match(both, /Open now until/);
    assert.match(both, /Moon up at both stations.*Moon elevation at the partner.*50 MHz.*Hz.*432 MHz/s);
    assert.match(show('Moonbounce', '2027-01-15T20:00', { partnerGrid: 'nonsense' }), /Enter a grid square such as AA00/);
    assert.match(show('Moonbounce', '2027-01-15T20:00', { moonMinEl: 45 }, { lat: 89, lon: 0 }), /does not reach 45° at your station/);
    assert.match(show('Moonbounce', '2027-01-15T20:00', { partnerGrid: 'RJ90', moonMinEl: 45 }, { lat: 0, lon: 0 }), /The moon is not up at both stations in the next 7 days\./);
    const gem = show('Meteor showers', '2027-12-14T08:00');
    assert.match(gem, /Geminids.*Dec 14, 2027|Geminids.*14.*2027/s);
    assert.match(gem, /about 20 UT.*at the peak.*Radiant up here, 83° high/s);
    assert.ok(gem.includes(astro.IMO_CREDIT) && gem.includes('href="https://www.imo.net"'));
    assert.match(show('Meteor showers', '2027-12-14T18:00', { partnerGrid: 'EN50' }), /Radiant below the horizon: no shower scatter expected/);
    assert.doesNotMatch(show('Meteor showers', '2027-12-06T08:00'), /Radiant (up|below)/, 'only near the peak');
    assert.doesNotMatch(show('Meteor showers', '2027-10-22T08:00'), /Orionids<\/b><div>[^<]* UT/);
    assert.match(show('Sky today', '2027-12-14T08:00'), /Geminids/);
    assert.equal(show('Sky today', '2027-03-05T00:00', { moonMinEl: 45 }, { lat: 89, lon: 0 }), '', 'hidden when empty');
    assert.equal(asked, 0, 'no network request');
  } finally { Date.now = realNow; globalThis.fetch = realFetch; }
});
test('the credit is in the panel and the guide, and nothing here opens a connection', async () => {
  assert.match(await readFile('src/features/astro/MeteorPanel.tsx', 'utf8'), /IMO_CREDIT/);
  const doc = await readFile('docs/astro.md', 'utf8');
  assert.ok(doc.includes(astro.IMO_CREDIT) && /MIT licence of this program does not cover/.test(doc));
  for (const f of ['shared/astro.ts', 'src/features/astro/MoonPanel.tsx', 'src/features/astro/MeteorPanel.tsx', 'server/features/astro/index.ts']) assert.doesNotMatch(await readFile(f, 'utf8'), /fetch\(|useApi|EventSource|WebSocket/, f);
});
test('the server saves the settings, refuses bad ones and asks nobody', async () => {
  const s = await startServer({ settings: { astro: { moonMinEl: 'high', partnerGrid: 'JO50' } } });
  try {
    const c = await s.get('config');
    assert.deepEqual([c.station.settings.astro.moonMinEl, c.station.settings.astro.partnerGrid, c.warnings.length], [5, 'JO50', 1]);
    assert.equal((await s.send('settings/astro', 'PUT', { upcomingDays: 30 })).status, 200);
    assert.equal((await s.send('settings/astro', 'PUT', { moonMinEl: 46 })).status, 400);
    assert.equal((await s.get('config')).station.settings.astro.upcomingDays, 30);
    assert.deepEqual((await s.requests()).filter((u) => /imo\.net|moon|meteor/i.test(u)), []);
  } finally { await s.stop(); }
});
