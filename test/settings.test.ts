import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { parsePrivate } from '../server/cache.ts';
import { SECTIONS } from '../shared/features/index.ts';
import { defaultsOf, parseSection, type Section } from '../shared/sections.ts';
import { STATION, fakeMesh, startServer } from './helpers.ts';

const demo = {
  id: 'demo', title: 'Demo', group: 'links',
  fields: [
    { key: 'on', type: 'bool', label: 'Connect', default: false, connects: true },
    { key: 'km', type: 'num', label: 'Radius', default: 150, min: 10, max: 500 },
    { key: 'host', type: 'text', label: 'Server', default: 'a.example', max: 20, pattern: '[a-z.]+' },
    { key: 'kind', type: 'choice', label: 'Kind', default: 'x', options: [['x', 'X'], ['y', 'Y']] },
    { key: 'list', type: 'many', label: 'List', default: ['x'], options: [['x', 'X'], ['y', 'Y']] },
    { key: 'from', type: 'time', label: 'From', default: '22:00' },
  ],
} as const satisfies Section;

test('strict parsing names the bad field', () => {
  const bad: [object, RegExp][] = [
    [{ on: 'yes' }, /Connect/], [{ km: 9 }, /Radius.*10 to 500/], [{ km: '50' }, /Radius/], [{ km: NaN }, /Radius/], [{ host: 'UPPER' }, /Server/], [{ host: 'a'.repeat(21) }, /Server/],
    [{ host: 'a.example\nuser' }, /Server/], [{ kind: 'z' }, /Kind/], [{ list: ['x', 'z'] }, /List/], [{ from: '24:00' }, /From/], [[], /not readable/],
  ];
  for (const [v, re] of bad) assert.throws(() => parseSection(demo, v, 'strict'), re, JSON.stringify(v));
  assert.deepEqual(parseSection(demo, { on: true, km: 10, host: ' b.example ', list: ['y', 'x', 'y'], from: '07:05', junk: 1 }, 'strict').values, { on: true, km: 10, host: 'b.example', kind: 'x', list: ['x', 'y'], from: '07:05' });
});
test('lenient parsing falls back to defaults and turns connections off', () => {
  const r = parseSection(demo, { on: true, km: 9999, host: 'b.example' }, 'lenient');
  assert.deepEqual([r.values.on, r.values.km, r.values.host], [false, 150, 'b.example']);
  assert.equal(r.warnings.length, 1);
  assert.equal(parseSection(demo, { on: true }, 'lenient').values.on, true);
});
test('every section is well formed, and every connection is off by default', () => {
  assert.equal(new Set(SECTIONS.map((s) => s.id)).size, SECTIONS.length);
  for (const s of SECTIONS) {
    assert.match(s.id, /^[a-z0-9-]+$/);
    assert.equal(new Set(s.fields.map((f) => f.key)).size, s.fields.length, s.id);
    assert.deepEqual(parseSection(s, defaultsOf(s), 'strict').values, defaultsOf(s), s.id);
    for (const f of s.fields) if (f.connects) assert.equal(f.default, false, s.id + '.' + f.key);
  }
});

const servers: Awaited<ReturnType<typeof startServer>>[] = [];
const start = async (...a: Parameters<typeof startServer>) => { const s = await startServer(...a); servers.push(s); return s; };
after(async () => { for (const s of servers) await s.stop(); });
const saved = async (s: { dir: string }) => JSON.parse(await readFile(path.join(s.dir, 'station.json'), 'utf8'));

test('a 0.1.0 settings file loads, and is copied before the first save', async () => {
  const example = await readFile('config/station.example.json', 'utf8');
  const old = JSON.stringify({ ...JSON.parse(example), futureKey: { a: 1 } });
  const s = await start({ config: old });
  const c = await s.get('config');
  assert.deepEqual([c.configured, c.warnings, c.station.callsign], [true, [], 'N0CALL']);
  assert.deepEqual(c.station.settings.alerts, defaultsOf(SECTIONS.find((x) => x.id === 'alerts')!));
  for (const l of (await s.get('equipment')).links) assert.equal(l.state, 'off', l.name);
  assert.equal((await s.send('settings/alerts', 'PUT', { maxPerHour: 3 })).status, 200);
  assert.equal(await readFile(path.join(s.dir, 'station.json.before-0.2'), 'utf8'), old);
  const now = await saved(s);
  assert.deepEqual([now.futureKey, now.settings.alerts.maxPerHour, now.callsign], [{ a: 1 }, 3, 'N0CALL']);
});
test('one bad value keeps the station, uses the default, warns, and survives a save elsewhere', async () => {
  const s = await start({ settings: { alerts: { maxPerHour: 9999, quietOn: false, later: 'kept' }, gone: { x: 1 } } });
  const c = await s.get('config');
  assert.deepEqual([c.configured, c.station.settings.alerts.maxPerHour, c.station.settings.alerts.quietOn], [true, 6, false]);
  assert.match(c.warnings.join(), /Most alerts in an hour/);
  await s.send('settings/aurora', 'PUT', { kp: 5 });
  assert.equal((await saved(s)).settings.alerts.maxPerHour, 9999);
  const r = await s.send('settings/alerts', 'PUT', { maxPerHour: 8 });
  assert.deepEqual(r.json.warnings, []);
  const now = (await saved(s)).settings;
  assert.deepEqual([now.alerts.maxPerHour, now.alerts.later, now.gone], [8, 'kept', { x: 1 }]);
});
test('a page from version 0.1 cannot erase new settings', async () => {
  const s = await start({ settings: { alerts: { maxPerHour: 9 } }, station: { notify: { satellites: ['ISS (ZARYA)'], minElevation: 33, leadMinutes: 5 } } });
  const old = { callsign: 'N0CALL', lat: 10, lon: 20, radios: [], antennas: [], integrations: {}, settings: { alerts: { maxPerHour: 1 } } };
  const r = await s.send('config', 'PUT', old);
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.station.settings.alerts.maxPerHour, r.json.station.notify.minElevation, r.json.station.lat], [9, 33, 10]);
  const r2 = await s.send('config', 'PUT', { notify: { satellites: [] } });
  assert.deepEqual(r2.json.station.notify, { satellites: [], minElevation: 33, leadMinutes: 5 });
  const many = Array.from({ length: 31 }, (_, i) => 'SAT ' + i);
  assert.match((await s.send('config', 'PUT', { notify: { satellites: many } })).json.error, /At most 30/);
});
test('section saves are checked, and saves at the same time are all kept', async () => {
  const s = await start();
  assert.equal((await s.send('settings/nothing', 'PUT', {})).status, 404);
  assert.equal((await s.send('settings/constructor', 'PUT', {})).status, 404);
  const bad = await s.send('settings/aurora', 'PUT', { kp: 50 });
  assert.deepEqual([bad.status, /Kp/.test(bad.json.error)], [400, true]);
  assert.match((await s.send('settings/aurora', 'PUT', { nope: 1 })).json.error, /nope/);
  await Promise.all([s.send('settings/aurora', 'PUT', { kp: 8 }), s.send('settings/flare', 'PUT', { minClass: 'X1' }), s.send('config', 'PUT', { place: 'Elsewhere' }), s.send('settings/aurora', 'PUT', { overheadPct: 50 })]);
  const f = await saved(s);
  assert.deepEqual([f.settings.aurora.kp, f.settings.aurora.overheadPct, f.settings.flare.minClass, f.place], [8, 50, 'X1', 'Elsewhere']);
});
test('a file that cannot be read is kept, not replaced', async () => {
  const mesh = await fakeMesh();
  for (const text of ['{ "callsign": "N0CALL", broken', JSON.stringify({ ...STATION, lat: 999, integrations: { meshcore: { enabled: true, transport: 'tcp', host: '127.0.0.1', port: mesh.port } } })]) {
    const s = await start({ config: text });
    const c = await s.get('config');
    assert.equal(c.configured, false);
    assert.match(c.warnings.join(), /could not be used/);
    assert.equal(await readFile(path.join(s.dir, 'station.json'), 'utf8'), text);
    const r = await s.send('config', 'PUT', { callsign: 'N0CALL', lat: 1, lon: 2 });
    assert.match(r.json.warnings.join(), /kept as station\.json\.broken-/);
    const copy = (await readdir(s.dir)).find((n) => n.startsWith('station.json.broken-'))!;
    assert.equal(await readFile(path.join(s.dir, copy), 'utf8'), text);
    assert.equal((await saved(s)).lat, 1);
  }
  assert.equal(mesh.seen.connections, 0);
  mesh.close();
});
test('a typing mistake in a private file is reported by line, without the text around it', async () => {
  const good = JSON.stringify(STATION, null, 2);
  const line = good.split('\n').findIndex((l) => l.includes('"lat"')) + 1;
  const mistakes: [string, number | null][] = [
    [good.replace('41.2345', '+41.2345'), line], [good.replace('41.2345', '41,2345'), line], [good.replace('41.2345', 'x41.2345'), line], [good.replace('"N0CALL"', 'N0CALL'), 2], [good.replace('41.2345,', '41.2345'), line + 1],
    [good.replace(': 41.2345', ' 41.2345'), line], ['x' + good, 1], [good + '\n41.2345', good.split('\n').length + 1], [good.slice(0, 60), null], ['', null], ['[41.2345,]', 1],
  ];
  for (const [text, at] of mistakes) assert.throws(() => parsePrivate(text), (e: Error) => {
    assert.doesNotMatch(e.message, /41|N0CALL|Testville/, e.message);
    if (at) assert.equal(e.message, 'it is not valid JSON, near line ' + at);
    return true;
  }, text);
  assert.equal(parsePrivate(String.fromCharCode(0xfeff) + good).lat, 41.2345);
  const s = await start({ config: mistakes[0][0] });
  const [w] = (await s.get('config')).warnings;
  assert.match(w, new RegExp('it is not valid JSON, near line ' + line + '\\.'));
  assert.match(s.output(), /not valid JSON/);
  assert.doesNotMatch(w + s.output(), /41\.23/);
});
test('a change names the section and the field; the first station counts as a change even if it equals the example', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hri-'));
  after(() => rm(dir, { recursive: true, force: true }));
  process.env.HRI_CONFIG = path.join(dir, 'station.json');
  const c = await import('../server/config.ts');
  await c.loadConfig();
  const seen: string[][] = [];
  c.changes.on('change', (k: Set<string>) => { seen.push([...k].sort()); });
  await c.saveSection('aurora', { kp: 7 });
  await c.saveConfig(JSON.parse(await readFile('config/station.example.json', 'utf8')));
  await c.saveConfig({ place: 'Example station' });
  assert.deepEqual(seen, [['section:aurora', 'section:aurora.kp'], ['configured']]);
});
test('before the station is entered, saving a section does not make the example yours', async () => {
  const s = await start({ config: null });
  assert.equal((await s.send('settings/aurora', 'PUT', { kp: 4 })).status, 200);
  assert.equal((await s.send('config', 'PUT', { notify: { minElevation: 1 } })).status, 400);
  await s.stop(true);
  const again = await start({ dir: s.dir });
  const c = await again.get('config');
  assert.deepEqual([c.configured, c.warnings, c.station.settings.aurora.kp], [false, [], 4]);
  assert.equal((await again.send('config', 'PUT', { callsign: 'N0CALL', lat: 1, lon: 2 })).json.station.settings.aurora.kp, 4);
});
