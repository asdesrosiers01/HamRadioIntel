// Needed DX: countries from callsigns, what the log lacks, whether the band is open, and the alert.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { defaultsOf } from '../shared/sections.ts';
import { section, type Settings } from '../shared/features/dxneeded.ts';
import { findingsOf, findNeeds, grid4, modeIn, NO_LOG, OUTSIDE, readLog, senderOf, statesNear, statesOfGrid, statesOfPark, type NeededItem, type NeededReply, type Sighting } from '../shared/needed.ts';
import { parseCty } from '../shared/cty.ts';
import { openFor, type OpenInput } from '../server/features/dxneeded/open.ts';
import { reference } from '../server/features/dxneeded/reference.ts';
import { feature, licenceNote, sightings } from '../server/features/dxneeded/index.ts';
import { emptyState, step } from '../server/notices/engine.ts';
import { readFile } from 'node:fs/promises';
import { assertPrivate, startServer, until, type Fixture, type StartOptions, type TestServer } from './helpers.ts';

const ref = await reference();
const cty = parseCty(await readFile('reference/cty.dat', 'utf8'));
const table = JSON.parse(await readFile('reference/dxcc.json', 'utf8'));
const S = defaultsOf(section) as Settings;
const NOW = Date.parse('2026-06-01T12:00:00Z');
const MIN = 60000;
const of = (c: string) => ref.entityOf(c)?.dxcc ?? null;

// --- Countries --------------------------------------------------------------------------------------
test('every country has one number of its own, and none is a starred entry', () => {
  assert.equal(cty.entities.length, 340);
  assert.equal(new Set(cty.entities.map((e) => table[e.prefix].dxcc)).size, 340);
  assert.deepEqual([table.K.dxcc, table.KL.dxcc, table.KH6.dxcc], [291, 6, 110]);
  assert.ok(![...cty.entities, ...cty.exact.values(), ...cty.prefixes.values()].some((e) => e.prefix.startsWith('*')));
  assert.equal(ref.ctyDate, '2025-01-15');
});
test('exact calls, prefixes and KG4', () => {
  assert.deepEqual(['OR4TN', 'MR6TMS', 'ZS85SARL', 'UI9XA'].map((c) => ref.entityOf(c)?.name), ['Antarctica', 'Scotland', 'South Africa', 'European Russia']);
  assert.deepEqual([ref.entityOf('OR4TN')!.how, ref.entityOf('UI9XA')!.how], ['exact', 'prefix']);
  assert.deepEqual([of('KG4AB'), of('KG4ABC'), of('KG4A')], [105, 291, 291]);
  // An exact entry wins over the length of the call.
  const other = [...cty.exact].find(([c, e]) => /^KG4[A-Z]{2}$/.test(c) && e.prefix !== 'KG4');
  if (other) assert.equal(of(other[0]), table[other[1].prefix].dxcc);
  const special = [...cty.exact].find(([c, e]) => /^KG4[A-Z]{3}$/.test(c) && e.prefix !== 'K');
  if (special) assert.equal(of(special[0]), table[special[1].prefix].dxcc);
  assert.ok(of('IT9ABC') === 248 && of('GM4ABC') === 279, 'starred parts fall back to a real country');
});
test('portable calls', () => {
  for (const c of ['K1ABC/MM', 'K1ABC/AM', 'OR4TN/MM', 'K1ABC/P/MM']) assert.equal(of(c), null, c);
  assert.deepEqual(['K1ABC/P', 'k1abc/m', 'K1ABC/QRP', 'K1ABC/4', 'K1ABC/JOTA'].map(of), [291, 291, 291, 291, 291]);
  assert.deepEqual(['KH6/K1ABC', 'K1ABC/KH6', 'F/K1ABC', 'VP2E/K1ABC', 'KG4/K1ABC', 'VE3/K1ABC/P', '9A3/K1ABC', '3DA0/K1ABC'].map((c) => ref.entityOf(c)?.name), ['Hawaii', 'Hawaii', 'France', 'Anguilla', 'Guantanamo Bay', 'Canada', 'Croatia', 'Kingdom of Eswatini']);
  assert.deepEqual([of('UA1ABC/9'), of('K1ABC/R'), of('K1ABC/LH'), of('W1AW/9IN')], [null, null, null, null], 'not sure means no answer');
});
test('nonsense has no country', () => {
  for (const c of ['Q1TEST', '', '/', '//', 'K1ABC/', 'CQ', 'TEST', '12345', 'K1ABC/VE3/F', 'K1 ABC', 'É1ABC', 'X'.repeat(5000), undefined as any, null as any, {} as any]) assert.equal(ref.entityOf(c), null, String(c).slice(0, 20));
  assert.throws(() => parseCty('<html>'), /could not be read/);
});

// --- The log ----------------------------------------------------------------------------------------
const contact = (p: object = {}) => ({ call: 'K1ABC', country: '', dxcc: 291 as number | null, state: '', grid: '', vucc: [] as string[], confirmed: [] as string[], ...p });
test('the country of a contact comes from the log, then the call, then the name', () => {
  const l = readLog([contact({ dxcc: 100 }), contact({ dxcc: null, call: 'JA1ABC' }), contact({ dxcc: null, call: 'Q1TEST', country: 'Fed. Rep. of Germany' }), contact({ dxcc: null, call: 'Q1TEST', country: 'Nowhere' })], [], ref);
  assert.deepEqual([[...l.country.keys()], l.estimated, l.contacts], [[100, 339, 230], 2, 4]);
});
test('states count only for the three US countries, and DC is Maryland', () => {
  const l = readLog([contact({ state: 'DC' }), contact({ dxcc: 1, state: 'ON' }), contact({ dxcc: 339, state: 'ME' }), contact({ state: 'PR' }), contact({ dxcc: 110 })], [], ref);
  assert.deepEqual([...l.state.keys()], ['MD', 'HI']);
});
test('LoTW, card and credit confirm; eQSL and QRZ do not; a DXCC credit confirms no state or grid', () => {
  for (const [c, yes] of [['lotw', true], ['card', true], ['credit', true], ['eqsl', false], ['qrz', false]] as const) assert.equal(readLog([contact({ state: 'ME', confirmed: [c] })], [], ref).state.get('ME')!.confirmed, yes, c);
  const l = readLog([contact({ state: 'ME', grid: 'FN54' })], [{ dxcc: 291 }, { dxcc: 339 }], ref);
  assert.deepEqual([l.country.get(291)!.confirmed, l.country.get(339)!.confirmed, l.state.get('ME')!.confirmed, l.grid.get('FN54')!.confirmed], [true, true, false, false]);
});
test('a contact with a grid and no state counts for the state, if the grid lies in one', () => {
  const l = readLog([contact({ grid: 'FN54ab', confirmed: ['lotw'] }), contact({ grid: 'EN10' }), contact({ dxcc: 1, grid: 'FN54' })], [], ref);
  assert.deepEqual([...l.state], [['ME', { confirmed: false, other: [] }]], 'worked, but not known to be confirmed; a shared grid gives none');
  assert.deepEqual(brief(needs([{ grid: 'FN54ab' }], [contact({ grid: 'FN54ab' })])), []);
});
test('RR73 is not a grid', () => {
  assert.deepEqual([grid4('RR73'), grid4('rr73'), grid4('fn54ab'), grid4('FN'), grid4(null), grid4('ZZ99')], [null, null, 'FN54', null, null, null]);
  assert.deepEqual([...readLog([contact({ grid: 'RR73', vucc: ['EN10', 'EN11'] })], [], ref).grid.keys()], ['EN10', 'EN11']);
});

// --- Places -----------------------------------------------------------------------------------------
test('states of grids and parks', () => {
  assert.deepEqual([statesOfGrid('FN54', ref), statesOfGrid('EN10', ref), statesOfGrid('JO65', ref), statesOfGrid('RR73', ref), statesOfGrid('', ref)], [['ME'], ['KS', 'NE'], [], [], []]);
  assert.deepEqual(statesOfGrid('EN10aw', ref), ['NE'], 'a finer grid well inside one state');
  assert.deepEqual(statesOfGrid('EN10aa', ref), ['KS', 'NE'], 'a finer grid at the border');
  assert.deepEqual([statesNear({ lat: 44.5, lon: -100 }, 10, ref.shapes), statesNear({ lat: 0, lon: 0 }, 10, ref.shapes)], [['SD'], []]);
  assert.deepEqual(['US-ME', 'US-NH,US-VT', 'US-DC,US-MD', 'CA-ON', 'US-PR', ''].map(statesOfPark), [['ME'], ['NH', 'VT'], ['MD'], [], [], []]);
});

const spot = (p: Partial<Sighting> = {}): Sighting => ({ call: 'K1ABC', mhz: 14.074, band: '20m', mode: 'FT8', info: '', time: NOW - MIN, source: 'PSK Reporter', lat: 40, lon: -97, ...p });
const needs = (list: Partial<Sighting>[], log = [contact()], basis: Settings['basis'] = 'worked', credits: { dxcc: number }[] = []) =>
  findNeeds({ sightings: list.map(spot), log: readLog(log, credits, ref), basis, self: 'N0CALL', now: NOW, maxAgeMs: 60 * MIN, ref });
const brief = (r: ReturnType<typeof needs>) => r.map((i) => i.needs.map((n) => [n.kind, n.value, n.grade].join(' ')));
test('a grid in one state is likely, a shared one only possible, and a portable call drops one grade', () => {
  assert.deepEqual(brief(needs([{ grid: 'FN54' }])), [['state ME likely', 'grid FN54 likely']]);
  assert.deepEqual(brief(needs([{ grid: 'EN10' }])), [['state KS or NE possible', 'grid EN10 likely']]);
  assert.deepEqual(brief(needs([{ call: 'K1ABC/P', grid: 'FN54' }])), [['state ME possible', 'grid FN54 possible']]);
  assert.deepEqual(brief(needs([{ call: 'VE3ABC', grid: 'EN82' }], [contact({ dxcc: 1 })])), [['grid EN82 likely']], 'a Canadian gives no state');
});
test('parks: one state is reported, several are all named', () => {
  assert.deepEqual(brief(needs([{ call: 'K1ABC/P', park: ['ME'] }, { grid: 'EN34', call: 'K1ABC/P' }])), [['state ME reported', 'grid EN34 possible']]);
  assert.deepEqual(brief(needs([{ park: ['NH', 'VT'] }], [contact({ state: 'NH', call: 'K1XYZ' })])), [['state NH or VT possible']]);
  assert.match(needs([{ park: ['NH', 'VT'] }], [contact({ state: 'NH', call: 'K1XYZ' })])[0].needs[0].why, /VT not in your log/);
});
test('a state logged for the call before is used, but never the call number', () => {
  assert.deepEqual(brief(needs([{}], [contact({ state: 'ME', confirmed: ['eqsl'] })], 'confirmed')), [['country United States likely', 'state ME log']]);
  assert.match(needs([{}], [contact({ state: 'ME', confirmed: ['eqsl'] })], 'confirmed')[0].needs[0].why, /worked but not confirmed, except by eQSL/);
  assert.deepEqual(needs([{ call: 'W6ABC' }]), []);
});
test('a second source that names another country makes it uncertain', () => {
  assert.deepEqual(brief(needs([{ call: 'JA1ABC', dxcc: 230 }])), [['country Japan uncertain']]);
  assert.deepEqual(brief(needs([{ call: 'JA1ABC', dxcc: 339 }])), [['country Japan likely']]);
});
test('a grid in another country makes the country uncertain', () => {
  const log = [contact({ state: 'TX', grid: 'EM12' })];
  const r = needs([{ call: 'KH6XX', grid: 'EM12aa' }], log);
  assert.deepEqual(brief(r), [['country Hawaii uncertain']]);
  assert.match(r[0].needs[0].why, /reports grid EM12aa, which is elsewhere/);
  assert.deepEqual(titles(items([{ call: 'KH6XX', grid: 'EM12aa' }]), { kinds: ['country'] }), []);
  const country = (call: string, grid: string, more: Partial<Sighting> = {}) => needs([{ call, grid, ...more }], [contact({ dxcc: 339 })])[0].needs[0].grade;
  assert.deepEqual([country('KH6XX', 'BL11'), country('K1ABC', 'FN54'), country('K1ABC', 'JO65'), country('DL1ABC', 'EM12'), country('DL1ABC', 'JO65')], ['likely', 'likely', 'uncertain', 'uncertain', 'likely']);
  assert.deepEqual([country('VE7ABC', 'CN89'), country('KH6/K1ABC', 'FN54'), country('KH6/K1ABC', 'FN54', { gridGrade: 'reported' })], ['likely', 'likely', 'uncertain'], 'neighbours share grids; PSK Reporter can give the home of a portable station');
});
test('what is not a station to work is left out', () => {
  assert.deepEqual(needs([
    { call: 'JA1ABC', mode: 'WSPR' }, { call: 'JA1ABC', time: NaN }, { call: 'JA1ABC', time: NOW + 60 * MIN }, { call: 'JA1ABC', time: NOW - 61 * MIN }, { call: 'JA1ABC', band: '' }, { call: 'JA1ABC', mhz: NaN },
    { call: 'JA1ABC', info: 'now QRT' }, { call: '' }, { call: undefined as any }, { call: 'FN42' }, { call: 'JA/N0CALL' },
  ]), []);
});
test('modes and senders are read from text', () => {
  assert.deepEqual([modeIn('tnx usb 59'), modeIn('FT8 -10'), modeIn('')], ['SSB', 'FT8', '']);
  assert.deepEqual(['CQ K1ABC FN42', 'CQ DX K1ABC FN42', 'W9XYZ K1ABC R-10', 'W9XYZ <PJ4/K1ABC> RR73', 'CQ', '', 'TNX BOB 73 GL'].map(senderOf), ['K1ABC', 'K1ABC', 'K1ABC', 'PJ4/K1ABC', null, null, null]);
});

// --- Open -------------------------------------------------------------------------------------------
const HERE = { lat: 41, lon: -97 };
const JAPAN = { lat: 36, lon: 138 };
const open = (o: Partial<OpenInput> = {}, i: object = {}) => openFor({ call: 'JA1ABC', band: '20m', mhz: 14.074, mode: 'FT8', ...JAPAN, ...i }, {
  here: HERE, now: NOW, settings: S, decodes: [], reports: [], reportsFailed: false, path: async () => ({ chance: 10, basisOk: true }), ...o });
const report = (p: object = {}) => ({ time: NOW - 6 * MIN, band: '20m', txLat: 41.2, txLon: -97.2, rxLat: 35, rxLon: 137, ...p });
const sure = async () => ({ chance: 95, basisOk: true });
test('open: heard here, heard nearby, predicted', async () => {
  const decode = { time: NOW - 2 * MIN, call: 'JA1ABC', message: '', mhz: 14.074 };
  assert.deepEqual(await open({ decodes: [decode], reports: [report()] }), { state: 'here', text: 'Open: heard here 2 min ago' });
  assert.equal((await open({ decodes: [{ ...decode, call: null, message: 'W9XYZ JA1ABC R-10' }] })).state, 'here');
  assert.equal((await open({ decodes: [{ ...decode, mhz: 7.074 }] })).state, 'no', 'heard on another band');
  assert.equal((await open({ decodes: [{ ...decode, mhz: null }] })).state, 'no', 'heard, but the band is not known');
  assert.deepEqual(await open({ reports: [report()] }), { state: 'nearby', text: 'Open: heard nearby 6 min ago' });
  assert.equal((await open({ reports: [report({ txLat: 35, txLon: 137, rxLat: 41, rxLon: -97 })] })).state, 'nearby', 'either direction');
  assert.deepEqual(await open({ path: sure }), { state: 'predicted', text: 'Open: predicted, 95% chance' });
  assert.equal((await open()).state, 'no');
});
test('not open: old or unrelated reports, weak models, no basis', async () => {
  for (const r of [report({ time: NOW - 31 * MIN }), report({ time: NaN }), report({ time: NOW + 60 * MIN }), report({ band: '15m' }), report({ rxLat: 51, rxLon: 0 }), report({ txLat: 30 })]) assert.equal((await open({ reports: [r] })).state, 'no');
  assert.equal((await open({ path: sure }, { band: '10m', mhz: 28.074 })).state, 'unknown');
  assert.equal((await open({ path: async () => ({ chance: 99, basisOk: false }) })).state, 'unknown');
  assert.equal((await open({ path: async () => { throw new Error('down'); } })).state, 'unknown');
  assert.equal((await open({ path: sure }, { lat: null, lon: null })).state, 'unknown');
  // Two neighbours that hear each other on 6 m do not open a path to a station 800 km away.
  assert.equal((await open({ reports: [report({ band: '6m', rxLat: 41.1, rxLon: -97.1 })] }, { band: '6m', mhz: 50.313, lat: 41, lon: -87.5 })).state, 'unknown');
  assert.match((await open({ reportsFailed: true }, { band: '6m' })).text, /could not be read/);
});

// --- Alerts -----------------------------------------------------------------------------------------
const items = (list: Partial<Sighting>[], more: Partial<NeededItem> = {}): NeededItem[] => needs(list).map((i) => ({ ...i, open: { state: 'nearby', text: 'Open: heard nearby 6 min ago' }, licence: '', ...more }));
const titles = (list: NeededItem[], s: Partial<Settings> = {}, now = NOW) => findingsOf(list, { ...S, ...s }, now).map((f) => f.title);
test('an alert names the need and says why', () => {
  const [f] = findingsOf(items([{ call: 'JA1ABC' }]), S, NOW);
  assert.deepEqual([f.title, f.why, f.key, f.rank], ['New country: Japan on 20m', 'From the callsign prefix; not in your log. Open: heard nearby 6 min ago.', 'country:Japan:20m', 3]);
});
test('possible, uncertain, old, closed and unwanted needs are silent', () => {
  assert.deepEqual(titles(items([{ grid: 'EN10' }])), []);
  assert.deepEqual(titles(items([{ call: 'JA1ABC', dxcc: 230 }])), []);
  assert.deepEqual(titles(items([{ call: 'JA1ABC', time: NOW - 16 * MIN }])), []);
  for (const state of ['no', 'unknown'] as const) assert.deepEqual(titles(items([{ call: 'JA1ABC' }], { open: { state, text: '' } })), []);
  assert.deepEqual(titles(items([{ call: 'JA1ABC' }]), { kinds: ['state', 'grid'] }), []);
});
test('an HF grid is listed but silent; the same grid on 6 m alerts', () => {
  const hf = items([{ grid: 'EN10' }]);
  assert.equal(hf[0].needs.at(-1)!.kind, 'grid');
  assert.deepEqual(titles(hf), []);
  assert.deepEqual(titles(items([{ grid: 'EN10', band: '6m', mhz: 50.313 }])), ['New grid: EN10 on 6m']);
});
test('outside the segment is listed, not alerted; without a class nothing is held back', () => {
  const no = () => ({ ok: false as const, reason: 'Outside' });
  const i = { mhz: 14.01, mode: 'CW', info: '' };
  assert.deepEqual([licenceNote(i, { licence: 'general' }, no), licenceNote(i, { licence: 'none' }, no), licenceNote(i, {}, no)], [OUTSIDE, '', '']);
  const list = items([{ call: 'JA1ABC' }], { licence: OUTSIDE });
  assert.deepEqual([list.length, titles(list), titles(list, { licenceOnly: false })], [1, [], ['New country: Japan on 20m']]);
});
test('an unknown mode is not "outside your segment"', () => {
  const note = (mhz: number, licence: 'technician' | 'general' | 'extra', mode = '', info = '59') => licenceNote({ mhz, mode, info }, { licence });
  assert.deepEqual([note(50.115, 'general'), note(50.115, 'extra'), note(144.2, 'general'), note(10.135, 'general'), note(5.357, 'general')], ['', '', '', '', '']);
  assert.deepEqual([note(5.357, 'technician'), note(10.135, 'technician'), note(14.01, 'general', 'CW'), note(14.2, 'general', 'SSB')], Array(4).fill(OUTSIDE));
  assert.deepEqual(titles(items([{ call: 'F5ABC', band: '6m', mhz: 50.115, mode: '', info: '59' }], { licence: note(50.115, 'general') })), ['New country: France on 6m']);
});
test('the same need stays silent for the chosen hours, and another band alerts', () => {
  const alerts = { on: true, quietOn: false, quietFrom: '22:00', quietTo: '07:00', through: [], maxPerHour: 60, kinds: ['dx'] };
  let st = emptyState();
  const see = (list: NeededItem[], now: number) => {
    const r = step(st, [{ kind: 'dx', verdict: { state: 'ok', findings: findingsOf(list, S, now) }, clearMinutes: S.repeatHours * 60, maxPerHour: 4 }], alerts, now);
    st = r.state;
    return r.popups.map((p) => p.title);
  };
  const at = (min: number, p: Partial<Sighting> = {}) => items([{ call: 'JA1ABC', ...p }]).map((i) => ({ ...i, time: NOW + min * MIN }));
  see([], NOW);
  assert.deepEqual(see(at(1), NOW + 2 * MIN), ['New country: Japan on 20m']);
  assert.deepEqual(see([], NOW + 60 * MIN), []);
  assert.deepEqual(see(at(120, { call: 'JH1XYZ' }), NOW + 121 * MIN), [], 'another station, the same need');
  assert.deepEqual(see(at(122, { band: '17m', mhz: 18.1 }), NOW + 122 * MIN), ['New country: Japan on 17m']);
  assert.deepEqual(see([], NOW + 200 * MIN), []);
  assert.deepEqual(see(at(15 * 60), NOW + 15 * 60 * MIN), ['New country: Japan on 20m']);
});

// --- Broken input -----------------------------------------------------------------------------------
test('spots with missing parts do no harm', () => {
  const bad: any = { call: null, khz: NaN, mode: null, where: null, note: null, lat: 0, lon: 0, time: NaN };
  const list = sightings({ dx: [{ ...bad, call: 'undefined', country: '', info: '', band: '' }], pota: [bad, { ...bad, call: 'K1ABC', khz: 14250, where: 'CA-ON', time: NOW }], psk: [{ tx: 'undefined', mhz: 14, band: '20m', mode: '', time: NaN, txLat: 0, txLon: 0, txGrid: '' } as any],
    decodes: [{ time: NOW, snr: 0, message: '', mhz: null, call: null, grid: null, lat: null, lon: null }] }, ref);
  assert.deepEqual(brief(needs(list, [contact({ dxcc: 1 })])), [['country United States uncertain', 'grid JJ00 possible']], 'a US call in a Canadian park');
});

// --- The server -------------------------------------------------------------------------------------
const running: TestServer[] = [];
after(async () => { for (const s of running) await s.stop(); });
const start = async (o: StartOptions) => { const s = await startServer(o); running.push(s); return s; };
const only = { alerts: { on: true, quietOn: false }, weather: { on: false }, flare: { on: false }, aurora: { on: false }, passes: { on: false } };
const ADIF = '<EOH><CALL:5>K1XYZ<QSO_DATE:8>20240102<TIME_ON:6>030400<BAND:3>20m<MODE:2>CW<DXCC:3>291<EOR>';
const iso = (ago = 2) => new Date(Date.now() - ago * MIN).toISOString().slice(0, 19);
const cluster = (over: object = {}): Fixture => ({ match: 'dxsummit', body: [{ time: iso(), dx_call: 'JA1ABC', de_call: 'W1ZZZ', frequency: 28074, info: 'FT8', dx_country: 'Japan', dx_latitude: 36, dx_longitude: -138, ...over }] });
const near = (band = 28.1246): Fixture => ({ match: 'wspr.live', body: { data: [[Date.now() / 1000 - 360, 'W0AAA', 'JA9ZZZ', 41.2, -97.9, 35, 137, band * 1e6, -10, 30, 9500, 'EN11', 'PM85']] } });
const parks: Fixture = { match: 'api.pota.app', body: [] };
const dxRule = async (s: TestServer) => (await s.get('notices')).rules.find((r: any) => r.kind === 'dx');

test('an empty log gives no list, a reason, and a rule that is off', async () => {
  const s = await start({ settings: only });
  const r = await s.get<NeededReply>('needed');
  assert.deepEqual([r.ready, r.reason, r.items], [false, NO_LOG, []]);
  await s.live();
  await until('the rule', async () => (await dxRule(s)).state === 'off');
  assert.equal((await dxRule(s)).reason, NO_LOG);
  assert.deepEqual((await s.requests()).filter((u) => /dxsummit|pota|pskreporter|wspr/.test(u)), []);
});
test('the example station is never used', async () => {
  const s = await start({ config: null });
  const r = await s.get<NeededReply>('needed');
  assert.deepEqual([r.ready, /Enter your callsign/.test(r.reason), await s.requests()], [false, true, []]);
});
test('a needed station that was heard nearby alerts once, and no callsign leaves this computer', async () => {
  const s = await start({ settings: only, fixtures: [cluster(), near(), parks] });
  await s.get('needed');
  assert.equal((await s.send('log', 'POST', { adif: ADIF })).status, 200);
  const r = await s.get<NeededReply>('needed');
  assert.deepEqual([r.ready, r.log.contacts, r.items.length], [true, 1, 1], 'the import counts at once');
  assert.deepEqual([r.items[0].call, r.items[0].band, r.items[0].mode, r.items[0].open.state, r.items[0].licence], ['JA1ABC', '10m', 'FT8', 'nearby', '']);
  assert.ok(!('failed' in r));
  const page = await s.live();
  await until('the alert', () => page.named('notice').length === 1);
  assert.equal(page.named('notice')[0].title, 'New country: Japan on 10m');
  for (const u of await s.requests()) assert.doesNotMatch(decodeURIComponent(u), /JA1ABC|K1XYZ|W1ZZZ|W0AAA|JA9ZZZ/i);
  await assertPrivate(s);
});
test('when every spot source fails, that is not "nothing needed"', async () => {
  const s = await start({ settings: only, fixtures: [{ match: 'dxsummit', body: '<html>Down</html>' }, { match: 'api.pota.app', body: { error: 'x' } }, { match: 'pskreporter', status: 503 }, near()] });
  assert.equal((await s.send('log', 'POST', { adif: ADIF })).status, 200);
  const r = await s.get<NeededReply>('needed');
  assert.deepEqual([r.ready, r.items, r.sources.filter((x) => x.ok).map((x) => x.name)], [true, [], ['WSPR.live']]);
  assert.match(r.reason, /not known/);
  await s.live();
  await until('the rule', async () => (await dxRule(s)).state === 'unknown');
});
test('with one spot source down, nothing found is "could not check"', async () => {
  const empty: Fixture = { match: 'dxsummit', body: [] };
  const psk: Fixture = { match: 'pskreporter', body: '<receptionReports></receptionReports>' };
  const state = async (...fixtures: Fixture[]) => {
    const s = await start({ settings: only, fixtures });
    assert.equal((await s.send('log', 'POST', { adif: ADIF })).status, 200);
    await s.live();
    await until('the rule', async () => !['waiting', 'off'].includes((await dxRule(s)).state));
    const r = await dxRule(s);
    return [r.state, r.reason];
  };
  assert.deepEqual(await Promise.all([state(empty, psk, parks), state(psk, parks)]), [['ok', ''], ['unknown', 'DX Summit cluster could not be read']]);
});
test('one feature module with one rule', () => { assert.deepEqual(feature.rules!.map((r) => r.kind), ['dx']); });
