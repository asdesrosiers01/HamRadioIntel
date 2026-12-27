import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, test } from 'node:test';
import { until } from './helpers.ts';
import type { Finding, Popup, Rule, Verdict } from '../shared/notices.ts';
import { dismiss, emptyState, isQuiet, mute, step, type EngineSettings, type EngineState, type Result } from '../server/notices/engine.ts';
import { createRunner } from '../server/notices/runner.ts';
import { currentFlare, inside, passKey, vtecKey, weatherFindings } from '../server/notices/rules.ts';

const MIN = 60000;
const HOUR = 60 * MIN;
const NOON = Date.UTC(2026, 5, 10, 12);
const set = (p: Partial<EngineSettings> = {}): EngineSettings => ({ on: true, quietOn: true, quietFrom: '22:00', quietTo: '07:00', through: ['weather'], maxPerHour: 6, kinds: ['weather', 'lightning', 'aurora', 'dx'], timeZone: 'UTC', ...p });
const f = (key: string, p: Partial<Finding> = {}): Finding => ({ key, rank: 1, level: 'notice', title: 'T ' + key, body: '', why: '', source: '', observedAt: 0, expiresAt: Infinity, ...p });
const ok = (kind: string, findings: Finding[] = [], p: Partial<Result> = {}): Result => ({ kind, verdict: { state: 'ok', findings }, clearMinutes: 60, ...p });
const unknown = (kind: string): Result => ({ kind, verdict: { state: 'unknown', reason: 'down' }, clearMinutes: 60 });

/** Feeds the engine and keeps its state, as the runner does. */
function engine(s = set(), state?: EngineState) {
  const e = {
    state: state ?? emptyState(), s,
    step(now: number, ...r: Result[]): Popup[] { const x = step(e.state, r, e.s, now); e.state = JSON.parse(JSON.stringify(x.state)); return x.popups; },
    titles: (now: number, ...r: Result[]) => e.step(now, ...r).map((p) => p.title),
    /** Get every kind past its first check. */
    settle(now: number) { e.step(now, ...e.s.kinds.map((k) => ok(k))); return e; },
  };
  return e;
}

test('one alert for one event, also after a restart', () => {
  const e = engine().settle(NOON);
  assert.deepEqual(e.titles(NOON + MIN, ok('aurora', [f('a')])), ['T a']);
  assert.deepEqual(e.titles(NOON + 2 * MIN, ok('aurora', [f('a', { title: 'New words' })])), []);
  assert.equal(e.state.active[0].title, 'New words');
  const again = engine(set(), JSON.parse(JSON.stringify({ ...e.state, checks: {} })));
  assert.deepEqual(again.titles(NOON + 3 * MIN, ok('aurora', [f('a')])), []);
});
test('a higher rank alerts again; falling and rising to the same rank does not', () => {
  const e = engine().settle(NOON);
  const at = (m: number, rank: number) => e.titles(NOON + m * MIN, ok('lightning', [f('near', { rank })])).length;
  assert.deepEqual([at(1, 1), at(2, 1), at(3, 2), at(4, 1), at(5, 2), at(6, 3)], [1, 0, 1, 0, 0, 1]);
  e.state = dismiss(e.state, e.state.active[0].id)!;
  assert.deepEqual([at(7, 3), at(8, 4)], [0, 1], 'a dismissed alert returns only when it gets worse');
});
test('unknown neither clears nor fires, and is not counted as clear time', () => {
  const e = engine().settle(NOON);
  e.step(NOON + MIN, ok('aurora', [f('a')]));
  for (let m = 2; m < 300; m += 10) assert.deepEqual(e.titles(NOON + m * MIN, unknown('aurora')), []);
  assert.equal(e.state.active.length, 1);
  assert.equal(e.state.active[0].unconfirmedSince, NOON + MIN);
  e.step(NOON + 300 * MIN, ok('aurora'));
  assert.equal(e.state.active.length, 1, 'the time without data does not count');
  e.step(NOON + 330 * MIN, ok('aurora'));
  e.step(NOON + 360 * MIN, ok('aurora'));
  assert.deepEqual([e.state.active.length, e.state.history[0].ended], [0, 'cleared']);
});
test('59 minutes clear keeps an alert, 60 ends it', () => {
  const e = engine().settle(NOON);
  e.step(NOON, ok('lightning', [f('near')]));
  e.step(NOON + 59 * MIN, ok('lightning'));
  assert.equal(e.state.active.length, 1);
  e.step(NOON + 60 * MIN, ok('lightning'));
  assert.equal(e.state.active.length, 0);
});
test('expiry ends an alert; back within the clearing time it is the same one', () => {
  const e = engine().settle(NOON);
  assert.equal(e.step(NOON, ok('dx', [f('x', { expiresAt: NOON + 10 * MIN })])).length, 1);
  assert.equal(e.step(NOON + 10 * MIN, ok('dx', [f('x', { expiresAt: NOON + 10 * MIN })])).length, 0);
  assert.equal(e.state.history[0].ended, 'expired');
  assert.equal(e.step(NOON + 20 * MIN, ok('dx', [f('x', { expiresAt: NOON + 30 * MIN })])).length, 0);
  assert.deepEqual([e.state.active.length, e.state.history.length], [1, 0]);
  e.step(NOON + 31 * MIN, ok('dx'));
  assert.equal(e.step(NOON + 90 * MIN, ok('dx', [f('x')])).length, 1, 'long after, it is new');
});
test('listed findings never alert until their level rises', () => {
  const e = engine().settle(NOON);
  assert.equal(e.step(NOON, ok('dx', [f('x', { level: 'list' })])).length, 0);
  assert.equal(e.step(NOON + MIN, ok('dx', [f('x')])).length, 1);
});
test('quiet hours across midnight and across both clock changes', () => {
  const q = (iso: string, p: object = {}) => isQuiet({ quietOn: true, quietFrom: '22:00', quietTo: '07:00', timeZone: 'America/New_York', ...p }, Date.parse(iso));
  assert.deepEqual([q('2026-06-11T01:59Z'), q('2026-06-11T02:00Z'), q('2026-06-11T04:30Z'), q('2026-06-11T10:59Z'), q('2026-06-11T11:00Z')], [false, true, true, true, false]);
  // Spring: 02:00 becomes 03:00. Autumn: 02:00 becomes 01:00. 07:00 stays 07:00 by the clock on the wall.
  assert.deepEqual([q('2026-03-08T10:59Z'), q('2026-03-08T11:00Z'), q('2026-11-01T11:59Z'), q('2026-11-01T12:00Z')], [true, false, true, false]);
  assert.equal(q('2026-03-08T07:00Z', { quietFrom: '23:00', quietTo: '02:30' }), false, 'an end time that the clock skips still ends quiet hours');
  assert.deepEqual([q('2026-06-11T17:00Z', { quietFrom: '12:00', quietTo: '14:00' }), q('2026-06-11T17:00Z', { quietFrom: '08:00', quietTo: '08:00' }), q('2026-06-11T04:30Z', { quietOn: false })], [true, false, false]);
});
test('at night weather passes, the rest is held, and one summary comes at 07:00', () => {
  const e = engine().settle(NOON);
  const night = Date.UTC(2026, 5, 10, 23);
  assert.deepEqual(e.titles(night, ok('weather', [f('w', { level: 'urgent' })]), ok('aurora', [f('a')]), ok('dx', [f('d1'), f('d2', { expiresAt: night + HOUR })])), ['T w']);
  assert.equal(e.state.active.find((n) => n.key === 'a')!.hold, 'quiet');
  for (let t = night + 15 * MIN; t < night + 8 * HOUR; t += 15 * MIN) assert.deepEqual(e.titles(t, ok('weather', [f('w')]), ok('aurora', [f('a')]), ok('dx', [f('d1')]), ok('lightning')), []);
  const morning = e.step(night + 8 * HOUR, ok('weather', [f('w')]), ok('aurora', [f('a')]), ok('dx', [f('d1')]), ok('lightning'));
  assert.deepEqual([morning.length, morning[0].title, morning[0].body.split('\n').sort()], [1, '2 active alerts', ['T a', 'T d1']]);
  const gone = e.state.history.find((n) => n.key === 'd2')!;
  assert.deepEqual([gone.ended, gone.sentAt], ['expired', null]);
  assert.deepEqual(e.step(night + 9 * HOUR, ok('aurora', [f('a')])), []);
});
test('the morning summary leaves out what could not be confirmed', () => {
  const e = engine().settle(NOON);
  const night = Date.UTC(2026, 5, 10, 23);
  e.step(night, ok('aurora', [f('a')]), ok('dx', [f('d')]));
  const t = night + 8 * HOUR;
  assert.deepEqual(e.titles(t, unknown('aurora'), ok('dx', [f('d')]), ok('weather'), ok('lightning')), ['T d']);
  assert.deepEqual(e.titles(t + 5 * MIN, ok('aurora', [f('a')])), ['T a'], 'it comes once it is confirmed');
});
test('extra alerts become one line an hour; weather and lightning are never limited', () => {
  const e = engine().settle(NOON);
  const many = Array.from({ length: 9 }, (_, i) => f('d' + i));
  const first = e.titles(NOON + MIN, ok('dx', many, { maxPerHour: 4 }));
  assert.deepEqual([first.length, first[4]], [5, '5 more needed stations']);
  assert.deepEqual(e.titles(NOON + 2 * MIN, ok('dx', [...many, f('d9')], { maxPerHour: 4 })), []);
  assert.equal(e.titles(NOON + 3 * MIN, ok('aurora', [f('a1'), f('a2'), f('a3')])).length, 2, 'the overall limit is 6');
  assert.equal(e.titles(NOON + 4 * MIN, ok('weather', Array.from({ length: 12 }, (_, i) => f('w' + i))), ok('lightning', [f('near')])).length, 13);
  assert.equal(e.titles(NOON + 62 * MIN, ok('dx', [...many, f('d10')], { maxPerHour: 4 })).length, 1);
});
test('a mute holds alerts of one kind and ends by itself', () => {
  const e = engine().settle(NOON);
  e.state = mute(e.state, 'dx', NOON + HOUR);
  assert.deepEqual(e.titles(NOON + MIN, ok('dx', [f('d'), f('short', { expiresAt: NOON + 30 * MIN })]), ok('aurora', [f('a')])), ['T a']);
  assert.equal(e.state.active.find((n) => n.key === 'd')!.hold, 'muted');
  assert.deepEqual(e.titles(NOON + 59 * MIN, ok('dx', [f('d')])), []);
  assert.deepEqual(e.titles(NOON + HOUR, ok('dx', [f('d')])), ['T d']);
  assert.deepEqual(e.state.mutes, {});
});
test('the very first run gives one summary, except weather and lightning', () => {
  const e = engine();
  const p = e.step(NOON, ok('weather', [f('w')]), ok('lightning', [f('near')]), ok('aurora', [f('a')]), ok('dx', [f('d1'), f('d2')]));
  assert.deepEqual(p.map((x) => x.title).sort(), ['3 active alerts', 'T near', 'T w']);
});
test('a first summary does not wait for ever for a slow rule', () => {
  const e = engine();
  assert.deepEqual(e.titles(NOON, ok('aurora', [f('a')]), ok('dx', [f('d')])), []);
  assert.deepEqual(e.titles(NOON + 3 * MIN), ['2 active alerts']);
});
test('a rule that is turned off ends its alerts', () => {
  const e = engine().settle(NOON);
  e.step(NOON, ok('aurora', [f('a')]));
  assert.deepEqual(e.step(NOON + MIN, { kind: 'aurora', verdict: { state: 'off', reason: 'Turned off' }, clearMinutes: 0 }), []);
  assert.equal(e.state.active.length, 0);
});
test('history stays within 500 entries and 30 days', () => {
  const e = engine(set({ maxPerHour: 60 })).settle(NOON);
  for (let i = 0; i < 6; i++) { const t = NOON + i * 3 * HOUR; e.step(t, ok('dx', Array.from({ length: 100 }, (_, k) => f(i + '-' + k, { expiresAt: t + MIN })))); e.step(t + 2 * MIN, ok('dx')); }
  assert.equal(e.state.history.length, 500);
  e.step(NOON + 31 * 24 * HOUR);
  assert.equal(e.state.history.length, 0);
});

// --- Runner -----------------------------------------------------------------------------------------
const dir = await mkdtemp(path.join(os.tmpdir(), 'hri-notices-'));
after(() => rm(dir, { recursive: true, force: true }));
const alerts = { on: true, quietOn: false, quietFrom: '22:00', quietTo: '07:00', through: [], maxPerHour: 6, sound: false } as any;
const rule = (kind: string, check: Rule['check'], p: Partial<Rule> = {}): Rule => ({ kind, name: kind, everySec: 60, on: () => true, clearMinutes: () => 60, check, ...p });
let files = 0;
const made: { stop(): void }[] = [];
afterEach(() => { for (const x of made.splice(0)) x.stop(); });
function runner(rules: Rule[], p: { file?: string; checkMs?: number } = {}) {
  const r = { t: NOON, last: NOON, on: true, sent: [] as Popup[] };
  const x = createRunner({ rules, settings: () => ({ ...alerts, on: r.on }), lastPageAt: () => r.last, notReady: () => null, push: (e, d) => { if (e === 'notice') r.sent.push(d as Popup); }, file: p.file ?? path.join(dir, 'n' + files++ + '.json'), now: () => r.t, checkMs: p.checkMs });
  made.push(x);
  return Object.assign(r, { x, async tick(ms = 0) { r.t += ms; r.last = Math.max(r.last, r.t); await x.tick(); } });
}
const found = (...list: Finding[]): Promise<Verdict> => Promise.resolve({ state: 'ok', findings: list });

test('a rule that throws or hangs leaves the others working', async () => {
  const r = runner([rule('weather', () => { throw new Error('boom'); }), rule('dx', () => new Promise(() => {})), rule('aurora', () => found(f('a')))], { checkMs: 50 });
  await r.tick();
  const { rules, active } = r.x.status();
  assert.deepEqual(rules.map((q) => [q.kind, q.state, q.reason]), [['weather', 'unknown', 'boom'], ['dx', 'unknown', 'No answer within 0 seconds'], ['aurora', 'ok', '']]);
  assert.equal(active.length, 1);
  r.x.stop();
});
test('rules run while a page is open and for ten minutes after', async () => {
  let n = 0;
  const r = runner([rule('dx', () => { n++; return found(); })]);
  await r.tick();
  r.t += 9 * MIN; await r.x.tick();
  assert.equal(n, 2);
  r.t += 2 * MIN; await r.x.tick();
  assert.equal(n, 2);
  r.x.stop();
});
test('turning alerts off ends those that are active; turning them on again does not repeat them', async () => {
  const file = path.join(dir, 'off.json');
  const r = runner([rule('weather', () => found(f('w', { level: 'urgent', expiresAt: NOON + 30 * MIN })))], { file });
  await r.tick();
  assert.equal(r.x.status().active.length, 1);
  r.on = false;
  await r.x.changed(false);
  const off = r.x.status();
  assert.deepEqual([off.on, off.active.length, off.dismissed, off.history[0].ended, off.rules[0].state], [false, 0, 0, 'off', 'off']);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).active.length, 0, 'also after a restart');
  r.t += MIN;
  r.on = true;
  await r.x.changed(false);
  assert.deepEqual([r.x.status().active.length, r.x.status().rules[0].state, r.sent.length], [1, 'ok', 1]);
});
test('the state is saved before an alert is shown, and a restart does not repeat it', async () => {
  const file = path.join(dir, 'restart.json');
  const rules = [rule('weather', () => found(f('w')))];
  const one = runner(rules, { file });
  await one.tick();
  assert.equal(one.sent.length, 1);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).active[0].sentAt, NOON);
  one.x.stop();
  const two = runner(rules, { file });
  await two.x.start();
  await until('first check', () => two.x.status().rules[0].state === 'ok');
  await two.tick(MIN);
  assert.equal(two.sent.length, 0);
  assert.equal(two.x.status().active.length, 1);
  two.x.stop();
});
test('a damaged state file is set aside', async () => {
  const file = path.join(dir, 'bad.json');
  await writeFile(file, '{');
  const r = runner([rule('weather', () => found(f('w')))], { file });
  await r.x.start();
  await until('first check', () => r.sent.length === 1);
  assert.equal(await readFile(file + '.broken', 'utf8'), '{');
  r.x.stop();
});
test('after a sleep, answers from before it are dropped and ended events stay silent', async () => {
  let answer: (v: Verdict) => void = () => {};
  let calls = 0;
  const r = runner([rule('weather', () => { calls++; return calls === 1 ? new Promise<Verdict>((d) => { answer = d; }) : found(f('old', { expiresAt: NOON + HOUR })); })]);
  const first = r.x.tick();
  await r.tick(3 * HOUR);
  assert.equal(calls, 2);
  answer({ state: 'ok', findings: [f('stale')] });
  await first;
  assert.deepEqual([r.sent.length, r.x.status().active.length], [0, 0]);
  r.x.stop();
});

// --- Rules ------------------------------------------------------------------------------------------
const square = (lat: number, lon: number, d = 1) => ({ type: 'Polygon', coordinates: [[[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]]] });
const alert = (p: object = {}) => ({ id: 'u1', geometry: null, event: 'Test Warning', headline: 'H', area: 'A', expires: new Date(NOON + HOUR).toISOString(), severity: 'Severe', certainty: 'Likely', sent: new Date(NOON).toISOString(), ends: null, vtec: [], ugc: [], ...p }) as any;
test('weather: shape hit, zone hit, neighbouring zone, severity and event keys', () => {
  const here = { lat: 40, lon: -90 };
  const find = (...a: any[]) => weatherFindings(a, here, ['QQZ001', 'QQC003'], 'Severe', NOON);
  assert.equal(find(alert({ geometry: square(40, -90) })).length, 1);
  assert.equal(find(alert({ geometry: square(45, -90) })).length, 0);
  assert.equal(find(alert({ ugc: ['QQZ001'] })).length, 1);
  assert.equal(find(alert({ ugc: ['QQZ002', 'QQC004'] })).length, 0);
  const v = '/O.NEW.KXYZ.TO.W.0015.260610T1200Z-260610T1300Z/';
  const [a] = find(alert({ id: 'x', ugc: ['QQC003'], vtec: [v] }));
  const [b] = find(alert({ id: 'y', ugc: ['QQC003'], severity: 'Extreme', vtec: [v.replace('NEW', 'CON')] }));
  assert.deepEqual([a.key, a.rank, b.key, b.rank], ['KXYZ.TO.W.0015', 1, 'KXYZ.TO.W.0015', 2]);
  assert.equal(find(alert({ ugc: ['QQC003'], vtec: [v.replace('NEW', 'CAN')] })).length, 0, 'cancelled');
  assert.equal(weatherFindings([alert({ ugc: ['QQZ001'] })], here, ['QQZ001'], 'Extreme', NOON).length, 0);
  assert.equal(vtecKey([v.replace('NEW', 'UPG'), '/O.NEW.KXYZ.TO.A.0002.260610T1200Z-260610T1300Z/']).key, 'KXYZ.TO.A.0002');
});
test('shapes with holes, several parts, and across the date line', () => {
  const ring = square(0, 0, 5).coordinates[0];
  const hole = square(0, 0, 1).coordinates[0];
  assert.deepEqual([inside({ lat: 0, lon: 0 }, { type: 'Polygon', coordinates: [ring, hole] }), inside({ lat: 3, lon: 0 }, { type: 'Polygon', coordinates: [ring, hole] })], [false, true]);
  assert.ok(inside({ lat: 40, lon: 10 }, { type: 'MultiPolygon', coordinates: [square(0, 0).coordinates, square(40, 10).coordinates] }));
  assert.ok(inside({ lat: 52, lon: -179.5 }, square(52, 180)));
  assert.equal(inside({ lat: 0, lon: 0 }, null), false);
});
test('two passes of one satellite in the lead time each keep their key when the orbit moves by seconds', () => {
  const edge = 3000000.5 * 10 * MIN;
  const next = edge + 93 * MIN;
  const [a, b] = [passKey(25544, edge - 3000), passKey(25544, next)];
  assert.notEqual(a, b);
  for (const shift of [3000, -2000, 4000]) assert.deepEqual([passKey(25544, edge + shift), passKey(25544, next + shift)], [a, b]);
  assert.notEqual(passKey(1, edge + 3000).split(':')[1], a.split(':')[1], 'the two sides of the edge would differ');
});
test('a flare lasts until 30 minutes below half the limit', () => {
  const rows = (...v: number[]) => v.map((flux, i) => ({ t: NOON + i * 10 * MIN, flux }));
  assert.equal(currentFlare(rows(1e-6, 4.9e-5), 5e-5), null);
  assert.equal(currentFlare(rows(1e-6, 6e-5, 3e-5, 2e-5, 2e-5, 2e-5), 5e-5)!.peak, 6e-5);
  assert.equal(currentFlare(rows(1e-6, 6e-5, 2e-5, 2e-5, 2e-5, 2e-5), 5e-5), null);
  assert.equal(currentFlare(rows(6e-5, 2e-5, 2e-5, 3e-5, 2e-5, 2e-5), 5e-5)!.peak, 6e-5);
});
test('a weather alert names a few areas and counts a long list', () => {
  const body = (area: string) => weatherFindings([alert({ area, ugc: ['XXZ001'] })], { lat: 40, lon: -100 }, ['XXZ001'], 'Severe', NOON)[0].body;
  assert.equal(body('North; South'), 'H\nNorth; South');
  assert.equal(body(Array(30).fill('Some County').join('; ')), 'H\n30 areas, including yours.');
});
