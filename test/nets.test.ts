// Nets: when they meet, the saved list, the reminders, and the spotter outlook.
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, test } from 'node:test';
import { channel, compareImport, MAX_NETS, next, onNow, parseNets, schedule, sessions, type Net } from '../shared/nets.ts';
import { reminders } from '../server/features/nets/index.ts';
import { expandZones, expiry, ownTime, readStatement, segments, spotterSection, verdict, type Found } from '../server/features/nets/spotter.ts';
import { emptyState, step, type EngineSettings } from '../server/notices/engine.ts';
import { sleep, startServer, until, type Fixture, type StartOptions } from './helpers.ts';

const MIN = 60000;
const DAY = 86400000;
const NY = 'America/New_York';
const raw = (p: object = {}) => ({ id: 'a', name: 'Test net', type: 'Club', mhz: 146.52, mode: 'FM', tz: 'UTC', rule: { kind: 'weekly', days: [3] }, start: '19:00', minutes: 60, remind: true, ...p });
const net = (p: object = {}): Net => parseNets([raw(p)])[0];
const at = (s: string) => Date.parse(s);
const year = (n: Net) => sessions(n, at('2026-01-01T00:00Z'), at('2027-01-01T00:00Z')).map((s) => new Date(s.start).toISOString().slice(0, 10));

// --- Times ------------------------------------------------------------------------------------------
test('weekly, monthly and seasonal nets meet on the right days of a year', () => {
  const weekly = year(net());
  assert.deepEqual([weekly.length, weekly[0], weekly.at(-1)], [52, '2026-01-07', '2026-12-30']);
  const second = year(net({ rule: { kind: 'monthly', nth: [2, 4], day: 3 } }));
  assert.deepEqual([second.length, ...second.slice(0, 4)], [24, '2026-01-14', '2026-01-28', '2026-02-11', '2026-02-25']);
  assert.deepEqual(year(net({ rule: { kind: 'monthly', nth: [5], day: 3 } })), ['2026-04-29', '2026-07-29', '2026-09-30', '2026-12-30']);
  const last = year(net({ rule: { kind: 'monthly', nth: [-1], day: 3 } }));
  assert.deepEqual([last.length, last[0], last[1], last[3]], [12, '2026-01-28', '2026-02-25', '2026-04-29']);
  assert.equal(year(net({ rule: { kind: 'monthly', nth: [5, -1], day: 3 } })).length, 12, 'the 5th and the last can be the same day, which is one session');
  const summer = year(net({ months: [6, 7, 8] }));
  assert.deepEqual([summer.length, summer[0], summer.at(-1)], [13, '2026-06-03', '2026-08-26']);
  assert.deepEqual(year(net({ rule: { kind: 'activated' } })), []);
});
test('clock changes: a skipped time moves to the next valid one, a repeated time runs once', () => {
  const daily = { tz: NY, rule: { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6] } };
  const spring = sessions(net({ ...daily, start: '02:30' }), at('2026-03-07T05:00Z'), at('2026-03-10T04:00Z')).map((s) => new Date(s.start).toISOString());
  assert.deepEqual(spring, ['2026-03-07T07:30:00.000Z', '2026-03-08T07:00:00.000Z', '2026-03-09T06:30:00.000Z']);
  const autumn = sessions(net({ ...daily, start: '01:30' }), at('2026-10-31T04:00Z'), at('2026-11-03T05:00Z')).map((s) => new Date(s.start).toISOString());
  assert.deepEqual(autumn, ['2026-10-31T05:30:00.000Z', '2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z']);
  // Half an hour is skipped here, and the clocks change on the other side of the date line.
  assert.equal(new Date(next(net({ ...daily, tz: 'Australia/Lord_Howe', start: '02:10' }), at('2026-10-03T12:00Z'))!.start).toISOString(), '2026-10-03T15:30:00.000Z');
});
test('a net across midnight is on after midnight, and other time zones give the right time', () => {
  const late = net({ start: '23:30' });
  assert.ok(onNow(late, at('2026-06-11T00:10Z')));
  assert.equal(onNow(late, at('2026-06-10T23:29Z')), null);
  assert.equal(onNow(late, at('2026-06-11T00:30Z')), null, 'the end is not part of it');
  const west = net({ tz: 'America/Los_Angeles', start: '20:00' });
  assert.equal(next(west, at('2026-06-10T00:00Z'))!.start, at('2026-06-11T03:00Z'));
  assert.equal(next(west, at('2026-06-11T03:00Z'))!.start, at('2026-06-18T03:00Z'), 'next is one that has not started');
  assert.ok(onNow(net({ minutes: 1440 }), at('2026-06-11T18:59Z')));
  assert.equal(next(net({ rule: { kind: 'monthly', nth: [5], day: 0 }, months: [2] }), at('2026-01-01T00:00Z'))!.start, at('2032-02-29T19:00Z'));
  assert.equal(next(net({ rule: { kind: 'activated' } }), 0), null);
});

// --- The list ---------------------------------------------------------------------------------------
test('a bad net is refused with its name and field', () => {
  const bad = (p: object, m: RegExp) => assert.throws(() => net(p), (e: Error) => { assert.match(e.message, /^Net 1/); assert.match(e.message, m); return true; });
  bad({ link: 'javascript:alert(1)' }, /\(Test net\): link/);
  for (const link of ['java\nscript:alert(1)', 'data:text/html,x', '//example.org', 'example.org', 5]) bad({ link }, /link/);
  assert.equal(net({ link: ' https://example.org/net ' }).link, 'https://example.org/net');
  bad({ tz: 'Mars/Base' }, /time zone/);
  bad({ tz: undefined }, /time zone/);
  for (const start of ['24:00', '7:00', '', null, 1900]) bad({ start }, /start/);
  for (const minutes of [4, 1441, 30.5, '60', null, NaN]) bad({ minutes }, /length/);
  for (const mhz of ['146.52', 0, -1, Infinity, {}]) bad({ mhz }, /frequency/);
  for (const rule of [null, [], {}, { kind: 'daily' }]) bad({ rule }, /days it meets/);
  bad({ rule: { kind: 'weekly', days: [] } }, /weekday/);
  bad({ rule: { kind: 'weekly', days: [7] } }, /weekday/);
  bad({ rule: { kind: 'weekly', days: '3' } }, /weekday/);
  bad({ rule: { kind: 'monthly', nth: [0], day: 1 } }, /week of the month/);
  bad({ rule: { kind: 'monthly', nth: [1] } }, /weekday/);
  bad({ months: [13] }, /month/);
  bad({ name: ' ' }, /name/);
  bad({ name: 'x'.repeat(81) }, /name must be 80/);
  bad({ name: 'a\nb' }, /name/);
  bad({ type: 'toString' }, /type/);
  bad({ remind: 'yes' }, /remind/);
  bad({ id: null }, /id/);
  assert.throws(() => parseNets([raw(), raw()]), /Net 2 \(Test net\): id is used/);
  assert.throws(() => parseNets([null]), /Net 1: is not readable/);
  for (const v of [undefined, null, {}, 'x']) assert.throws(() => parseNets(v), /not a list/);
  assert.throws(() => parseNets(Array.from({ length: MAX_NETS + 1 }, (_, i) => raw({ id: 'n' + i }))), /At most 300/);
  const n = parseNets([{ ...raw({ rule: { kind: 'activated' } }), start: undefined, minutes: undefined, extra: 1 }])[0];
  assert.deepEqual([n.start, n.minutes, 'extra' in n], ['00:00', 60, false]);
  assert.match(schedule(net({ months: [6, 7], rule: { kind: 'monthly', nth: [4, 2], day: 3 } })), /^Every 2nd and 4th Wed of the month at 19:00 \(UTC\), only in Jun and Jul$/);
  assert.equal(channel(net({ tone: '100.0' })), '146.520 MHz, FM, tone 100.0');
});
test('an import adds only what is new', () => {
  let n = 0;
  const id = () => 'new' + n++;
  const have = [net()];
  const file = { nets: [raw({ id: 'other' }), raw({ name: 'Second' }), raw({ name: 'Second' })] };
  const r = compareImport(file, have, id);
  assert.deepEqual([r.fresh.map((x) => x.name), r.same], [['Second'], 2]);
  assert.notEqual(r.fresh[0].id, 'a');
  assert.deepEqual(compareImport(JSON.parse(JSON.stringify({ nets: have })), have, id), { fresh: [], same: 1 });
  for (const v of [null, 5, {}, { nets: {} }]) assert.throws(() => compareImport(v, have, id), /no list of nets/);
  assert.throws(() => compareImport([raw({ link: 'javascript:1' })], have, id), /link/);
});
const servers: { stop(keep?: boolean): Promise<void> }[] = [];
after(() => Promise.all(servers.map((s) => s.stop())));
const start = async (o: StartOptions) => { const s = await startServer(o); servers.push(s); return s; };

test('the list is saved, an old rev changes nothing, and a damaged file is kept', async () => {
  const s = await start({ settings: { alerts: { on: false } } });
  const first = await s.get('nets');
  assert.deepEqual(first, { rev: 0, nets: [], sessions: [], onNow: [], warning: '' });
  const daily = raw({ rule: { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6] }, start: '00:00', minutes: 1440 });
  const saved = await s.send('nets', 'PUT', { rev: 0, nets: [daily] });
  assert.equal(saved.status, 200, saved.body);
  assert.deepEqual([saved.json.onNow, saved.json.sessions.length >= 7], [['a'], true]);
  const live = await s.live();
  for (const rev of [0, saved.json.rev + 1, undefined, String(saved.json.rev)]) {
    const old = await s.send('nets', 'PUT', { rev, nets: [] });
    assert.deepEqual([old.status, old.json.error], [409, 'Your nets changed in another window. Reload and try again.']);
  }
  const bad = await s.send('nets', 'PUT', { rev: saved.json.rev, nets: [raw({ link: 'javascript:alert(1)' })] });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /Test net.*link/);
  assert.equal((await s.send('nets', 'PUT', { rev: saved.json.rev })).status, 400);
  assert.deepEqual((await s.get('nets')).nets, saved.json.nets);
  // Two pages save at the same moment: one wins.
  const both = await Promise.all([1, 2].map((i) => s.send('nets', 'PUT', { rev: saved.json.rev, nets: [raw({ name: 'Page ' + i })] })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  await until('other pages are told', () => live.named('nets').length === 1);

  const file = path.join(s.dir, 'data', 'nets.json');
  for (const damaged of ['{"rev": 5, "nets": [{"id"', '[]', '{"rev":5,"nets":[{"id":"q","name":"Old net"}]}']) {
    await writeFile(file, damaged);
    const r = await s.get('nets');
    assert.deepEqual([r.nets, r.rev], [[], 0]);
    assert.match(r.warning, /could not be used/);
    assert.equal(await readFile(file, 'utf8'), damaged, 'reading does not touch it');
  }
  const after = await s.send('nets', 'PUT', { rev: 0, nets: [] });
  assert.match(after.json.warning, /kept as nets\.json\.broken-/);
  const copy = (await readdir(path.join(s.dir, 'data'))).find((n) => n.startsWith('nets.json.broken-'))!;
  assert.match(await readFile(path.join(s.dir, 'data', copy), 'utf8'), /Old net/);
});

// --- Reminders --------------------------------------------------------------------------------------
test('a reminder comes once for each session, at the lead time', () => {
  const list = [net(), net({ id: 'b', name: 'No reminder', remind: false }), net({ id: 'c', rule: { kind: 'activated' } })];
  const s: EngineSettings = { on: true, quietOn: false, quietFrom: '22:00', quietTo: '07:00', through: [], maxPerHour: 60, kinds: ['net'] };
  let st = emptyState();
  const shown: string[] = [];
  for (let t = at('2026-06-08T00:00Z'); t < at('2026-06-22T00:00Z'); t += MIN) {
    const r = step(st, [{ kind: 'net', verdict: { state: 'ok', findings: reminders(list, 10, t) }, clearMinutes: 5 }], s, t);
    st = r.state;
    for (const p of r.popups) shown.push(new Date(t).toISOString().slice(0, 16) + ' ' + p.title);
  }
  assert.deepEqual(shown, ['2026-06-10T18:50 Net: Test net', '2026-06-17T18:50 Net: Test net']);
  assert.deepEqual(st.active, []);
  const f = reminders([net()], 0, at('2026-06-10T19:00Z'))[0];
  assert.deepEqual([f.key, f.expiresAt, f.level], ['a ' + at('2026-06-10T19:00Z'), at('2026-06-10T20:00Z'), 'notice']);
  assert.match(f.body, /by schedule/);
  assert.equal(reminders([net()], 0, at('2026-06-10T18:59Z')).length, 0);
});
test('the server reminds once, also after a restart', async () => {
  const soon = new Date(Date.now() + 8 * MIN).toISOString().slice(11, 16);
  const list = [raw({ start: soon, rule: { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6] } }), raw({ id: 'c', name: 'Storm net', rule: { kind: 'activated' } })];
  const s = await start({ settings: { alerts: { quietOn: false } } });
  const saved = await s.send('nets', 'PUT', { rev: 0, nets: list });
  assert.equal(saved.status, 200, saved.body);
  const live = await s.live();
  const nets = async (x: typeof s) => (await x.get('notices')).active.filter((n: any) => n.kind === 'net');
  await until('the reminder', async () => (await nets(s)).some((n: any) => n.sentAt !== null), 25000);
  const before = await nets(s);
  assert.deepEqual(before.map((n: any) => n.title), ['Net: Test net']);
  // The alert is saved before the page is told, so the page can hear of it a little later.
  await until('the page is told', () => live.named('notice').length >= 1);
  await s.stop(true);
  const again = await start({ dir: s.dir });
  const live2 = await again.live();
  await until('a new check', async () => (await again.get('notices')).rules.some((r: any) => r.kind === 'net' && r.state === 'ok'));
  await sleep(300);
  assert.deepEqual((await nets(again)).map((n: any) => n.id), before.map((n: any) => n.id));
  assert.equal(live2.named('notice').filter((n: any) => /Net/.test(n.title + n.body)).length, 0);
  // A damaged list is "could not check", not "no nets".
  await writeFile(path.join(again.dir, 'data', 'nets.json'), 'x');
  await again.send('settings/nets', 'PUT', { leadMinutes: 9 });
  await until('the fault shows', async () => (await again.get('notices')).rules.some((r: any) => r.kind === 'net' && r.state === 'unknown'));
  assert.equal((await nets(again)).length, 1);
});

// --- The spotter statement --------------------------------------------------------------------------
test('zone codes expand, also over line ends', () => {
  assert.deepEqual([...expandZones('AAZ003>006-503-BBZ001-\n002-CCC010>CCC012-')], ['AAZ003', 'AAZ004', 'AAZ005', 'AAZ006', 'AAZ503', 'BBZ001', 'BBZ002', 'CCC010', 'CCC011', 'CCC012']);
  assert.deepEqual([...expandZones('003-xx-AAZ9-AAZ009>001-')], [], 'unreadable parts are left out');
  const issued = at('2026-12-30T12:00Z');
  assert.equal(expiry('312030', issued), at('2026-12-31T20:30Z'));
  assert.equal(expiry('010230', issued), at('2027-01-01T02:30Z'));
  assert.equal(expiry('291200', issued), at('2026-12-29T12:00Z'), 'already over');
  assert.equal(expiry('002500', issued), null);
  assert.equal(expiry('459999', issued), null);
  const s = segments('000\r\nFLUS41 KTST 301200\r\nHWOTST\r\n\r\nAAZ001>003-\r\n007-BBZ011-\r\n012-311200-\r\nSomewhere-\r\nText one\r\n$$\r\n\r\nAAZ004-311200-\r\nText two\r\n$$\r\nTST', issued);
  assert.deepEqual(s.map((x) => [x.zones.size, /Text (\w+)/.exec(x.text)![1]]), [[6, 'one'], [1, 'two']]);
  assert.ok(s[0].zones.has('BBZ012'));
});
test('the statement ends at $$, && or the next heading', () => {
  const T = 'Spotters may be needed\ntonight.\n\nSecond part.';
  for (const end of ['\n$$\nnot this', '\n&&\nnot this', '\n.AVIATION...\nnot this', '\n.DAY ONE...Tonight\nnot this', '\n\nMARINE OUTLOOK...\nnot this', '\n...WIND ADVISORY UNTIL 6 PM...\nnot this', ''])
    assert.equal(spotterSection('.DAY ONE...\nA storm.\n\n.SPOTTER INFORMATION STATEMENT...\n\n' + T + '\n' + end), T, JSON.stringify(end));
  assert.equal(spotterSection('.SPOTTER INFORMATION STATEMENT...Not needed.\r\n\r\n$$'), 'Not needed.');
  assert.equal(spotterSection('.HAZARDS...\nSnow.\n\nSPOTTER AND EMERGENCY MANAGEMENT ACTION STATEMENT...\nActivation Not Expected.\n\n&&'), 'Activation Not Expected.');
  assert.equal(spotterSection('.DAY ONE...\nThe spotter information statement...is below.'), '');
  assert.equal(spotterSection('.SPOTTER INFORMATION STATEMENT...\n\n$$'), '');
  const own = ownTime(spotterSection('.SPOTTER INFORMATION STATEMENT...\nIssued at 519 PM CST Sat Dec 26 2026\n\nNot needed.\n-- End Changed Discussion --\n&&'));
  assert.deepEqual(own, { text: 'Not needed.', issued: at('2026-12-26T23:19Z') });
  assert.equal(ownTime('Issued at 1205 AM EDT Mon Jun 1 2026\nx').issued, at('2026-06-01T04:05Z'));
  assert.equal(ownTime('Issued at 99 XX').issued, null);
});
test('the wording is read in the right order', () => {
  const cases: [string, string][] = [
    ['Spotter activation will not be needed today and tonight.', 'not expected'],
    ['Spotter activation is not anticipated.', 'not expected'],
    ['Spotter activation is not expected at this time.', 'not expected'],
    ['Activation Not Expected', 'not expected'],
    ["Spotters won't be needed.", 'not expected'],
    ['Spotter activation is not\nexpected, but reports of hail are requested.', 'not expected'],
    ['Activation is requested only for the coast and is not expected inland.', 'not expected'],
    ['Activation is not expected. Reports of snowfall are requested.', 'not expected'],
    ['Spotter activation will likely be needed this evening.', 'likely'],
    ['Weather spotters will likely be needed tonight.', 'likely'],
    ['Spotter activation is requested from 4 PM.', 'likely'],
    ['Spotter activation is expected.', 'likely'],
    ['Spotters are requested to activate at noon.', 'likely'],
    ['Weather spotters may be needed this afternoon.', 'possible'],
    ['Spotter activation is possible late tonight.', 'possible'],
    ['Spotter activation may be requested.', 'possible'],
    ['Spotter activation will not be needed today. Spotters may be needed Monday.', 'possible'],
    ['Please report snow and ice measurements.', 'reports wanted'],
    ['Spotters are requested to report snow totals.', 'reports wanted'],
    ['Measurements of ice are requested.', 'reports wanted'],
    ['Spotters should monitor the forecast for later today into Monday.', 'unclear'],
    ['Severe storms are possible and heavy snow is expected.', 'unclear'],
    ['Follow the usual steps if spotters are activated.', 'unclear'],
    ['', 'unclear'],
  ];
  for (const [text, want] of cases) assert.equal(readStatement(text), want, text);
});
test('only a need for spotters alerts, and an old copy is "could not check"', () => {
  const now = at('2026-06-10T15:00Z');
  const o: Found = { state: 'ok', office: 'TST', zone: 'AAZ002', product: 'HWO', issued: now - MIN, expires: now + DAY, reading: 'likely', text: 'Words of the office.', url: 'https://example.org/', reason: '', checkedAt: now };
  const v = verdict(o, now);
  assert.ok(v.state === 'ok' && v.findings.length === 1);
  assert.deepEqual([v.findings[0].title, v.findings[0].key.startsWith('TST likely 2026-06-1')], ['Spotters may be needed', true]);
  assert.equal((verdict({ ...o, reading: 'possible' }, now) as any).findings.length, 1);
  for (const reading of ['not expected', 'reports wanted', 'unclear'] as const) assert.deepEqual(verdict({ ...o, reading }, now), { state: 'ok', findings: [] });
  assert.equal(verdict({ ...o, reason: 'old', checkedAt: now - 2 * 3600000 }, now).state, 'unknown');
  assert.equal(verdict({ ...o, reason: 'old', checkedAt: null }, now).state, 'unknown');
  assert.equal(verdict({ ...o, state: 'unavailable' }, now).state, 'unknown');
  assert.deepEqual(verdict({ ...o, state: 'none' }, now), { state: 'ok', findings: [] });
});

const API = 'api.weather.gov/products/types/';
const stamp = (t: number) => new Date(t).toISOString().slice(8, 16).replace(/[T:]/g, '');
const hwoText = (one: string, two: string, end = Date.now() + 6 * 3600000) => '\n000\nFLUS41 KTST 010000\nHWOTST\n\nAAZ001-\n005>007-' + stamp(end) + '-\nPlace one-\n\n.DAY ONE...\nQuiet.\n\n.SPOTTER INFORMATION STATEMENT...\n\n' + one + '\n\n$$\n\nAAZ002>\n004-' + stamp(end) + '-\nPlace two-\n\n.SPOTTER INFORMATION STATEMENT...\n\n' + two + '\n\n$$\n';
const product = (text: string, ago = 0) => ({ issuingOffice: 'KTST', issuanceTime: new Date(Date.now() - ago).toISOString(), productText: text });
const POINTS: Fixture = { match: 'api.weather.gov/points/', body: { properties: { cwa: 'TST', forecastZone: 'https://api.weather.gov/zones/forecast/AAZ003', county: 'https://api.weather.gov/zones/county/AAC003' } } };
const offices = (type: string, ...names: string[]): Fixture[] => [{ match: API + type + '/locations', body: { '@context': [], locations: Object.fromEntries(names.map((n) => [n, n + ' office'])) } }];
const latest = (type: string, body: unknown, more: Partial<Fixture> = {}): Fixture => ({ match: API + type + '/locations/TST/latest', body, ...more });
const ON = { nets: { spotterOn: true }, alerts: { on: false } };

test('the statement for the zone of the user is found, with few requests', async () => {
  const s = await start({ settings: { nets: { spotterOn: true, spotterAlert: true }, alerts: { quietOn: false } }, fixtures: [POINTS, latest('HWO', product(hwoText('Spotters will not be needed.', 'Spotters may be needed tonight.'))), ...offices('HWO', 'TST')] });
  const o = await s.get('nets/outlook');
  assert.deepEqual([o.state, o.office, o.zone, o.product, o.reading, o.text], ['ok', 'TST', 'AAZ003', 'HWO', 'possible', 'Spotters may be needed tonight.']);
  assert.ok(o.expires > Date.now() && /^https:\/\/forecast\.weather\.gov\//.test(o.url));
  await s.get('nets/outlook');
  await s.live();
  await until('the alert', async () => (await s.get('notices')).active.some((n: any) => n.kind === 'spotter' && n.title === 'Spotters may be needed'), 25000);
  const asked = await s.requests();
  assert.equal(asked.filter((u) => u.includes(API)).length, 2, asked.join('\n'));
  assert.ok(!asked.some((u) => /arrl\.org\/arrl-net|hwn\.org|voipwx|netlogger|forecast\.weather\.gov/i.test(u)), asked.join('\n'));
});
test('an office that is not on the list is not asked for, and the discussion is tried', async () => {
  const s = await start({ settings: ON, fixtures: [POINTS, latest('AFD', product('\nAFDTST\n\n.SHORT TERM...\nRain.\n\n.SPOTTER INFORMATION STATEMENT...\nIssued at 101 AM EST Fri Jan 2 2026\n\nNot needed.\n\n&&\n')), ...offices('HWO', 'ABC'), ...offices('AFD', 'TST')] });
  const old = await s.get('nets/outlook');
  assert.deepEqual([old.state, old.reason], ['none', 'No spotter statement found for your office.'], 'a statement from another month does not count');
  assert.ok(!(await s.requests()).some((u) => u.includes('HWO/locations/')));
});
test('an expired segment is ignored, and the discussion can hold the statement', async () => {
  const s = await start({ settings: ON, fixtures: [POINTS, latest('HWO', product(hwoText('One.', 'Spotters may be needed.', Date.now() - 3600000), 7200000)), latest('AFD', product('\n.SPOTTER INFORMATION STATEMENT...\nSpotter activation is not expected.\n\n&&\n')), ...offices('HWO', 'TST'), ...offices('AFD', 'TST')] });
  const o = await s.get('nets/outlook');
  assert.deepEqual([o.state, o.product, o.reading, o.text], ['ok', 'AFD', 'not expected', 'Spotter activation is not expected.']);
});
test('no statement anywhere is none; a fault is not', async () => {
  const s = await start({ settings: ON, fixtures: [POINTS, latest('HWO', product('\nAAZ003-' + stamp(Date.now() + 3600000) + '-\nQuiet.\n$$')), latest('AFD', product('Nothing on this subject.')), ...offices('HWO', 'TST'), ...offices('AFD', 'TST')] });
  const o = await s.get('nets/outlook');
  assert.deepEqual([o.state, o.reading, o.reason], ['none', null, 'No spotter statement found for your office.']);
  for (const fixtures of [
    [],
    [POINTS, { match: API, status: 500 }],
    [POINTS, { match: API, body: '<html>Down</html>' }],
    [POINTS, { match: API, body: { locations: {} } }],
    [POINTS, latest('HWO', { productText: null }), ...offices('HWO', 'TST')],
    [POINTS, latest('HWO', product('x'), { status: 500 }), ...offices('HWO', 'TST')],
  ] as Fixture[][]) {
    const t = await start({ settings: ON, fixtures });
    const r = await t.get('nets/outlook');
    assert.deepEqual([r.state, r.reading, !!r.reason], ['unavailable', null, true], JSON.stringify(fixtures));
  }
  const abroad = await start({ settings: ON, fixtures: [{ match: '/points/', status: 404 }] });
  assert.equal((await abroad.get('nets/outlook')).state, 'off');
});
test('with the outlook off, or no station entered, the National Weather Service is not asked', async () => {
  const s = await start({ settings: { nets: { spotterAlert: true }, weather: { on: false } } });
  assert.equal((await s.get('nets/outlook')).state, 'off');
  await s.live();
  await until('the rule ran', async () => (await s.get('notices')).rules.some((r: any) => r.kind === 'spotter' && r.state === 'off' && /Turn it on/.test(r.reason)));
  assert.deepEqual((await s.requests()).filter((u) => u.includes('weather.gov')), []);
  const early = await start({ config: JSON.stringify({ settings: ON }) });
  assert.equal((await early.get('nets/outlook')).state, 'off');
  assert.deepEqual((await early.requests()).filter((u) => u.includes('weather.gov')), []);
});
