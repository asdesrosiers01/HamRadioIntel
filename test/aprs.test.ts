import assert from 'node:assert/strict';
import net from 'node:net';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { defaultsOf } from '../shared/sections.ts';
import { section, type AprsReply } from '../shared/features/aprs.ts';
import { KissFrames, parseAx25 } from '../server/features/aprs/ax25.ts';
import { listening } from '../server/features/aprs/index.ts';
import { Lines, loginCall } from '../server/features/aprs/internet.ts';
import { kindOf, parseLine, parsePayload, type Fix, type Packet } from '../server/features/aprs/parse.ts';
import { createStore, gateOf } from '../server/features/aprs/store.ts';
import { listen, sleep, startServer, until, type StartOptions } from './helpers.ts';

const near = (a: number | null, b: number, tol: number) => assert.ok(a !== null && Math.abs(a - b) <= tol, 'expected ' + b + ', got ' + a);
const bin = (s: string) => Buffer.from(s, 'latin1');
const read = (s: string | Buffer, dest = 'APRS') => parsePayload({ dest, payload: typeof s === 'string' ? Buffer.from(s) : s });
const fix = (s: string | Buffer, dest?: string): Fix => { const r = read(s, dest); assert.ok(r && 'fix' in r, 'no position in ' + s); return r.fix; };
const MINUTE = 60000;

/** Bytes of an AX.25 frame. A star after a digipeater means that it has repeated the packet. */
const ax25 = (source: string, dest: string, digis: string[], payload: string | Buffer, control = 3, pid = 0xf0) => {
  const all = [dest, source, ...digis];
  return Buffer.concat([...all.map((a, i) => {
    const [call, ssid = '0'] = a.replace('*', '').split('-');
    return Buffer.from([...[...call.padEnd(6)].map((c) => c.charCodeAt(0) << 1), (a.endsWith('*') ? 0x80 : 0) | 0x60 | (Number(ssid) << 1) | (i === all.length - 1 ? 1 : 0)]);
  }), Buffer.from([control, pid]), Buffer.from(payload)]);
};
const kiss = (frame: Buffer, type = 0) => Buffer.from([0xc0, ...[type, ...frame].flatMap((b) => (b === 0xc0 ? [0xdb, 0xdc] : b === 0xdb ? [0xdb, 0xdd] : [b])), 0xc0]);
const radio = (source: string, digis: string[], payload: string, dest = 'APRS') => parseAx25(Buffer.concat([Buffer.from([0]), ax25(source, dest, digis, payload)]))!;
const line = (s: string) => parseLine(Buffer.from(s))!;
const makeStore = (limits: Record<string, unknown> = {}) => createStore(() => ({ ...defaultsOf(section), ...limits }) as any, () => 'Q1TEST');
const POS = '=4100.00N/09800.00W-';

test('uncompressed positions', () => {
  const p = fix('=4903.50N/07201.75W-Test /A=001234');
  near(p.lat, 49.0583, 1e-4);
  near(p.lon, -72.0292, 1e-4);
  assert.deepEqual([p.symbol, p.comment, p.altM, p.ambiguityKm, p.course, p.speedKt], ['/-', 'Test', 376, 0, null, null]);
  const moving = fix('/092345z4903.50S/07201.75E>088/036 mobile');
  assert.deepEqual([moving.lat < 0, moving.lon > 0, moving.course, moving.speedKt, moving.comment], [true, true, 88, 36, 'mobile']);
  assert.deepEqual([fix('!4903.50N/07201.75W>000/000').course, fix('!4903.50N/07201.75W>360/010').course, fix('!4903.50N/07201.75W>.../...').speedKt], [null, 360, null]);
});
test('a rough position keeps its size', () => {
  const p = fix('!4903.  N/07201.  W-');
  near(p.lat, 49 + 3.5 / 60, 1e-6);
  near(p.ambiguityKm, 1.31, 0.01);
  assert.ok(fix('!49  .  N/072  .  W-').ambiguityKm > 70);
  assert.equal(read('!4 03.50N/07201.75W-'), null);
});
test('compressed positions', () => {
  const p = fix('=/5L!!<*e7>7P[');
  near(p.lat, 49.5, 1e-3);
  near(p.lon, -72.75, 1e-3);
  near(p.speedKt, 36.2, 0.05);
  assert.deepEqual([p.course, p.symbol, p.altM], [88, '/>', null]);
  near(fix('=/5L!!<*e7>{?!').rangeKm, 20.13 * 1.609, 0.1);
  near(fix('=/5L!!<*e7OS]S').altM, 10004 * 0.3048, 2);
  const none = fix('=/5L!!<*e7> sT');
  assert.deepEqual([none.course, none.speedKt, none.rangeKm, none.altM], [null, null, null, null]);
  assert.equal(fix('=a5L!!<*e7# sT').symbol, '0#');
});
test('Mic-E', () => {
  const p = fix('`(_fn"Oj/', 'S32U6T');
  near(p.lat, 33 + 25.64 / 60, 1e-6);
  near(p.lon, -(12 + 7.74 / 60), 1e-6);
  assert.deepEqual([p.speedKt, p.course, p.symbol], [20, 251, '/j']);
  assert.equal(fix('`(_fn"Oj/>"4T}hello', 'S32U6T-3').altM, 61);
  assert.equal(fix('`(_fn"Oj/>"4T}hello', 'S32U6T').comment, 'hello');
  assert.equal(read('`(_fn"Oj', 'S32U6T'), null);
  // Its bytes can be control characters, so nothing may be trimmed.
  const odd = fix(bin('`(_f\x1c\x20\x1fj/'), 'S32U6T');
  near(odd.lon, p.lon, 1e-9);
  assert.equal(odd.speedKt, 0);
  assert.ok(fix('`(_fn"Oj/', 'S32U6Z').ambiguityKm > 0);
  for (const dest of ['APRS', 'S32A6T', 'S39U6T', 'ZZZZZZ']) assert.equal(read('`(_fn"Oj/', dest), null, dest);
});
test('positions at 0,0 or off the Earth are dropped', () => {
  for (const s of ['!0000.00N/00000.00W-', '!9103.50N/07201.75W-', '!4903.50N/18101.75W-', '!4963.50N/07201.75W-', '!4903.50N/072', '!', '/092345z', '@4903.50N/07201.75W-']) assert.equal(read(s), null, s);
});
test('weather: missing values are null', () => {
  const w = fix('!4903.50N/07201.75W_220/004g005t077r000p...P   h00b09900wRSW').weather!;
  assert.deepEqual(w, { windDeg: 220, windMph: 4, gustMph: 5, tempC: 25, humidity: 100, pressureHpa: 990, rain1hMm: 0, rain24hMm: null, rainTodayMm: null });
  assert.equal(fix('!4903.50N/07201.75W_.../...g...t-05').weather!.tempC, -20.6);
  assert.equal(fix('!4903.50N/07201.75W_.../...g...t...').weather, null);
  assert.equal(fix('!4903.50N/07201.75W_.../...g...t...').comment, '');
  const alone = read('_10090556c220s004g005t077s001h50b10132');
  assert.ok(alone?.type === 'weather');
  assert.deepEqual([alone.weather.windMph, alone.weather.humidity, alone.weather.pressureHpa, alone.weather.rain1hMm], [4, 50, 1013.2, null]);
  assert.equal(read('_10090556'), null);
});
test('objects, items, status and messages', () => {
  const o = read(';LEADER   *092345z4903.50N/07201.75W>088/036Race');
  assert.ok(o?.type === 'object' && !o.killed);
  assert.deepEqual([o.name, o.fix.course, o.fix.comment], ['LEADER', 88, 'Race']);
  assert.deepEqual(read(';LEADER   _092345z4903.50N/07201.75W>'), { type: 'object', name: 'LEADER', killed: true });
  const i = read(')AID #2!4903.50N/07201.75WA');
  assert.ok(i?.type === 'object' && !i.killed && i.name === 'AID #2');
  assert.deepEqual(read(')AID #2_4903.50N/07201.75WA'), { type: 'object', name: 'AID #2', killed: true });
  assert.equal(read(')AB!4903.50N/07201.75WA'), null);
  assert.deepEqual(read('>092345zNet at 8'), { type: 'status', text: 'Net at 8' });
  assert.deepEqual(read(':Q2TEST   :Hello{001'), { type: 'message', to: 'Q2TEST', text: 'Hello' });
  assert.equal(read(':Q2TEST   :ack001'), null);
  for (const s of ['$GPRMC,1', 'T#005,1', '?APRS?', 'text !4903.50N/07201.75W-']) assert.equal(read(s), null, s);
});
test('symbols', () => {
  assert.deepEqual(['/O', '\\O', '/>', '/-', 'I#', '/_', '/$'].map(kindOf), ['balloon', 'other', 'car', 'house', 'digipeater', 'weather', 'other']);
});

test('KISS frames', () => {
  const a = ax25('Q2TEST', 'APRS', [], POS);
  const k = new KissFrames();
  assert.deepEqual(k.add(kiss(a).subarray(0, 9)), []);
  assert.equal(k.add(kiss(a).subarray(9))[0].length, a.length + 1);
  assert.equal(k.add(Buffer.concat([kiss(a), kiss(a)])).length, 2);
  assert.deepEqual(k.add(Buffer.from([0xc0, 0xc0, 0xc0])), []);
  assert.deepEqual([...k.add(Buffer.from([0xc0, 0, 0xdb, 0xdc, 0xdb, 0xdd, 0xc0]))[0]], [0, 0xc0, 0xdb]);
  assert.deepEqual([...k.add(Buffer.from([0, 0xdb, 0x41, 0x42, 0xc0]))[0]], [0, 0x42], 'a bad escape is ignored');
  assert.deepEqual(k.add(Buffer.from([0, 1, 0xdb, 0xc0, 0, 0xdc, 0xc0])).map((f) => [...f]), [[0, 1], [0, 0xdc]], 'it does not reach the next frame');
  assert.deepEqual(k.add(Buffer.concat([Buffer.alloc(100000, 65), kiss(a)])).length, 1, 'too long');
  assert.deepEqual(new KissFrames().add(Buffer.concat([Buffer.from('noise'), kiss(a)])).length, 1, 'joined in the middle');
});
test('AX.25 addresses', () => {
  const parse = (f: Buffer, type = 0) => parseAx25(Buffer.concat([Buffer.from([type]), f]));
  const digis = Array.from({ length: 9 }, (_, i) => 'Q' + i + 'DIG-' + (i + 1));
  assert.deepEqual(parse(ax25('Q2TEST-9', 'APRS', [], POS)), { source: 'Q2TEST-9', dest: 'APRS', path: [], payload: Buffer.from(POS) });
  assert.equal(parse(ax25('Q2TEST', 'APRS', digis.slice(0, 8), POS))!.path.length, 8);
  assert.equal(parse(ax25('Q2TEST', 'APRS', digis, POS)), null);
  assert.ok(parse(ax25('Q2TEST', 'APRS', [], POS), 0x30), 'any radio channel');
  assert.equal(parse(ax25('Q2TEST', 'APRS', [], POS), 6), null, 'not data');
  assert.equal(parse(ax25('Q2TEST', 'APRS', [], POS, 0x3f)), null);
  assert.equal(parse(ax25('Q2TEST', 'APRS', [], POS, 3, 0xcf)), null);
  const f = ax25('Q2TEST', 'APRS', ['Q3DIG*'], POS);
  for (let i = 0; i < 24; i++) assert.equal(parse(f.subarray(0, i)), null);
});
test('Internet lines', () => {
  const p = line('Q2TEST-9>APRS,Q3DIG*,WIDE2-1,qAR,Q4GATE:>on: air');
  assert.deepEqual([p.source, p.path.map((h) => h.used), p.payload.toString()], ['Q2TEST-9', [true, false, false, false], '>on: air']);
  for (const s of ['', ':', 'A>B', 'A>B:', '>B:x', 'TOOLONGCALL>B:x', 'A B>C:x', 'A>B,<x>:x']) assert.equal(line(s), null, s);
  const l = new Lines();
  assert.deepEqual(l.add(Buffer.from('ab')).length, 0);
  assert.deepEqual(l.add(Buffer.from('c\r\n\nd\n' + 'x'.repeat(511) + '\n' + 'y'.repeat(512) + '\nlast\r\n')).map((x) => x.toString().slice(0, 4)), ['abc', '', 'd', 'xxxx', 'last']);
});

const only = (r: AprsReply, call: string) => r.stations.find((s) => s.call === call)!;
test('direct, via a digipeater, via a general name and relayed are told apart', () => {
  const s = makeStore();
  s.add(radio('Q2AAA', ['WIDE1-1', 'WIDE2-1'], POS), 'radio', 1000);
  s.add(radio('Q2BBB', ['Q3DIG-3*', 'WIDE2-1'], POS), 'radio', 1000);
  s.add(radio('Q2CCC', ['Q3DIG-3*', 'WIDE2*'], POS), 'radio', 1000);
  s.add(radio('Q2DDD', ['WIDE1*', 'WIDE2-1'], POS), 'radio', 1000);
  s.add(radio('Q2EEE', [], '}Q2FFF>APRS,TCPIP,Q2EEE*:' + POS), 'radio', 1000);
  const r = s.report(2000);
  assert.deepEqual(['Q2AAA', 'Q2BBB', 'Q2CCC', 'Q2DDD', 'Q2EEE', 'Q2FFF'].map((c) => [only(r, c).heard, only(r, c).via]), [
    ['direct', ''], ['via', 'via Q3DIG-3'], ['via', 'probably via Q3DIG-3'], ['via', 'via an unnamed digipeater'], ['direct', ''], ['relayed', 'relayed by Q2EEE'],
  ]);
});
test('an Internet copy neither makes nor ends a radio mark, and the mark expires', () => {
  const s = makeStore();
  const web = (call: string, path = 'qAR,Q1TEST-10') => line(call + '>APRS,' + path + ':' + POS);
  s.add(web('Q2AAA'), 'internet', 1000);
  assert.deepEqual([only(s.report(1000), 'Q2AAA').heard, only(s.report(1000), 'Q2AAA').gate], [null, 'gated by your station']);
  // The same packet from the air, a moment later, still counts as heard.
  s.add(radio('Q2AAA', [], POS), 'radio', 2000);
  assert.deepEqual([only(s.report(2000), 'Q2AAA').heard, only(s.report(2000), 'Q2AAA').packets], ['direct', 1]);
  for (let t = 40000; t <= 60 * MINUTE; t += 40000) s.add(web('Q2AAA', 'Q3DIG*,qAO,Q9GATE'), 'internet', t);
  const later = only(s.report(60 * MINUTE), 'Q2AAA');
  assert.deepEqual([later.heard, later.radioAt, later.gate], ['direct', 2000, 'gated by Q9GATE']);
  assert.deepEqual([only(s.report(61 * MINUTE), 'Q2AAA').heard, only(s.report(61 * MINUTE), 'Q2AAA').radioAt], [null, null]);
  assert.equal(gateOf(line('Q2AAA>APRS,TCPIP*,qAC,T2TEST:x').path, 'Q1TEST'), '');
});
test('a copy through a digipeater does not hide that it was heard direct', () => {
  const s = makeStore();
  s.add(radio('Q2AAA', ['WIDE1-1'], POS), 'radio', 1000);
  s.add(radio('Q2AAA', ['Q3DIG*'], POS), 'radio', 2000);
  s.add(radio('Q2AAA', ['Q3DIG*'], '>later'), 'radio', 50000);
  const a = only(s.report(51000), 'Q2AAA');
  assert.deepEqual([a.heard, a.radioAt, a.packets, a.status], ['direct', 1000, 2, 'later']);
});
test('objects: the sender is heard, a killed one goes, and a late copy does not bring it back', () => {
  const s = makeStore();
  const live = ';RACE     *092345z4903.50N/07201.75W>';
  s.add(radio('Q2AAA', [], live), 'radio', 1000);
  let r = s.report(1000);
  assert.deepEqual([r.objects[0].call, r.objects[0].from, only(r, 'Q2AAA').heard, only(r, 'Q2AAA').lat], ['RACE', 'Q2AAA', 'direct', null]);
  s.add(radio('Q2AAA', [], live.replace('*', '_')), 'radio', 2000);
  s.add(line('Q2AAA>APRS,qAR,Q4GATE:' + live), 'internet', 3000);
  r = s.report(3000);
  assert.deepEqual([r.objects.length, r.counts], [0, { parsed: 2, ignored: 0 }]);
});
test('another sender on the Internet cannot remove or move an object that the receiver heard', () => {
  const s = makeStore();
  const sky = (mark: string, at = '4100.00N/09800.00W') => ';SKY1     ' + mark + '092345z' + at + 'O';
  s.add(radio('Q2AAA', [], sky('*')), 'radio', 1000);
  s.add(line('Q9BAD>APRS,qAC,T2TEST:' + sky('_')), 'internet', 2000);
  s.add(line('Q9BAD>APRS,qAC,T2TEST:' + sky('*', '1000.00N/01000.00W')), 'internet', 3000);
  const [o] = s.report(3000).objects;
  assert.deepEqual([o.from, o.lat, o.heard, s.balloons(3000).length], ['Q2AAA', 41, 'direct', 1]);
  s.add(line('Q2AAA>APRS,qAC,T2TEST:' + sky('_')), 'internet', 4000);
  assert.equal(s.report(4000).objects.length, 0, 'its own sender can end it');
  // Known only from the Internet, or no longer heard: the newest sender counts, as usual in APRS.
  s.add(line('Q2AAA>APRS:' + sky('*')), 'internet', 100000);
  s.add(line('Q3AAA>APRS:' + sky('*')), 'internet', 200000);
  assert.equal(s.report(200000).objects[0].from, 'Q3AAA');
});
test('packets marked !x! are not kept, also when relayed; messages only when asked for', () => {
  let show = false;
  const s = createStore(() => ({ ...defaultsOf(section), showMessages: show }) as any, () => 'Q1TEST');
  s.add(line('Q2AAA>APRS:' + POS + ' !x!'), 'internet', 1);
  s.add(radio('Q2BBB', [], '}Q2AAA>APRS:' + POS + '!x!'), 'radio', 1);
  assert.deepEqual([s.sizes(), s.report(1).counts.ignored], [{ stations: 0, objects: 0, seen: 0, messages: 0 }, 2]);
  s.add(line('Q2AAA>APRS::Q2BBB    :one'), 'internet', 1);
  assert.equal(s.report(1).messages.length, 0);
  show = true;
  s.add(line('Q2AAA>APRS::Q2BBB    :two'), 'internet', 1);
  assert.deepEqual(s.report(1).messages.map((m) => m.text), ['two']);
});
test('old stations go, and only the newest are kept', () => {
  const s = makeStore({ maxStations: 100 });
  for (let i = 0; i < 150; i++) s.add(line('Q2AAA-' + i.toString(36).toUpperCase() + '>APRS:' + POS), 'internet', 1000 + i);
  const r = s.report(2000);
  assert.deepEqual([r.stations.length, r.stations[0].call], [100, 'Q2AAA-45']);
  assert.equal(s.report(1149 + 3 * 60 * MINUTE).stations.length, 1);
  assert.equal(s.report(1150 + 3 * 60 * MINUTE).stations.length, 0);
});
test('balloons', () => {
  const s = makeStore();
  const at = (sym: string, ft: number) => '!4100.00N' + sym[0] + '09800.00W' + sym[1] + '/A=' + String(ft).padStart(6, '0');
  s.add(line('Q2AAA-11>APRS:' + at('/O', 100)), 'internet', 1000);
  s.add(line('Q2BBB-11>APRS:' + at('/>', 100)), 'internet', 1000);
  s.add(line('Q2CCC-11>APRS:' + at('/>', 9000)), 'internet', 1000);
  s.add(line('Q2DDD-11>APRS:' + at('\\O', 90000)), 'internet', 1000);
  s.add(radio('Q2EEE-11', [], at('/>', 100)), 'radio', 1000);
  s.add(radio('Q2EEE-11', [], at('/>', 1100)), 'radio', 61000);
  s.add(line('Q2BBB-11>APRS:' + at('/>', 3000)), 'internet', 4000);
  s.add(radio('Q2FFF', [], ';SKY1     *092345z4100.00N/09800.00WO'), 'radio', 61000);
  assert.deepEqual(s.balloons(61000).map((b) => [b.id, b.strength, b.heard, b.climbMs]), [['Q2AAA-11', 'likely', 'internet', null], ['Q2CCC-11', 'possible', 'internet', null], ['Q2EEE-11', 'possible', 'radio', 5.1], ['SKY1', 'likely', 'radio', null]]);
  const on = { internet: true, kiss: true };
  assert.equal(listening({ internet: false, kiss: false }, { internet: 0, kiss: 0 }, 1e9).state, 'off');
  assert.match(listening(on, { internet: 1, kiss: 0 }, 1e9).reason, /receiver is not connected/);
  assert.equal(listening(on, { internet: 1, kiss: 1e9 - 1000 }, 1e9).state, 'unknown');
  assert.equal(listening({ internet: true, kiss: false }, { internet: 1, kiss: 0 }, 1e9).state, 'ok');
});
test('random and cut-off packets do no harm', () => {
  let seed = 12345;
  const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
  const s = makeStore({ maxStations: 100, showMessages: true });
  const good = [POS, '=/5L!!<*e7>7P[', '`(_fn"Oj/>"4T}', ';LEADER   *092345z4903.50N/07201.75W>', ')AID!4903.50N/07201.75WA', '_10090556c220s004g005t077h50b10132', '!4903.50N/07201.75W_220/004g005t077', '}Q2AAA>APRS:' + POS, ':Q2TEST   :hi'];
  const k = new KissFrames();
  for (let i = 0; i < 10000; i++) {
    const b = Buffer.from(good[rnd(good.length)]);
    for (let j = rnd(4); j > 0; j--) b[rnd(b.length)] = rnd(256);
    const payload = rnd(4) ? b.subarray(0, 1 + rnd(b.length)) : Buffer.from(Array.from({ length: 1 + rnd(80) }, () => rnd(256)));
    const p: Packet = { source: 'Q' + rnd(500), dest: rnd(2) ? 'S32U6T' : 'APRS', path: rnd(2) ? [{ call: 'WIDE1', used: true }] : [], payload };
    s.add(p, rnd(2) ? 'radio' : 'internet', i);
    parseLine(payload);
    for (const f of k.add(payload)) parseAx25(f);
  }
  const size = s.sizes();
  assert.ok(size.stations <= 100 && size.objects <= 100 && size.seen <= 10000 && size.messages <= 200, JSON.stringify(size));
  for (const e of [...s.report(10000).stations, ...s.report(10000).objects]) if (e.lat !== null) assert.ok(Math.abs(e.lat) <= 90 && Math.abs(e.lon!) <= 180 && [e.speedKt, e.altM, e.course, e.rangeKm].every((v) => v === null || Number.isFinite(v)));
  const many = makeStore();
  for (let i = 0; i < 10500; i++) many.add(line('Q2AAA>APRS:>' + i), 'internet', 1);
  assert.equal(many.sizes().seen, 10000);
});

test('callsigns that cannot log in', () => {
  const bad: [string, string][] = [['N0CALL', ''], ['N0CALL', '5'], ['NOCALL', ''], ['SERVER', ''], ['Q1TEST/P', ''], ['Q1', ''], ['Q1TEST', '0'], ['Q1TESTS', '10'], ['AA1BCDEF', '']];
  for (const [c, ssid] of bad) { const r = loginCall(c, ssid); assert.ok('error' in r && r.error.length > 10, c + ' ' + ssid); }
  assert.deepEqual([loginCall('q1test', ''), loginCall('Q1TEST', '10')], [{ call: 'Q1TEST' }, { call: 'Q1TEST-10' }]);
});

/** A server that records what it is sent. */
async function fake(greet: (c: net.Socket) => void) {
  const got: string[] = [];
  const open = new Set<net.Socket>();
  const s = net.createServer((c) => {
    const i = got.push('') - 1;
    open.add(c);
    c.on('error', () => {});
    c.on('close', () => open.delete(c));
    c.on('data', (d) => { got[i] += d.toString('latin1'); });
    greet(c);
  });
  const port = await listen(s);
  after(() => { for (const c of open) c.destroy(); s.close(); });
  return { port, got, open, send: (d: string | Buffer) => { for (const c of open) c.write(d); }, drop: () => { for (const c of open) c.destroy(); } };
}
const start = async (o: StartOptions) => { const s = await startServer({ station: { callsign: 'Q1TEST' }, ...o }); after(() => s.stop()); return s; };
const state = async (s: Awaited<ReturnType<typeof start>>, name: string) => (await s.get('equipment')).links.find((l: any) => l.name === name);

test('the receiver link never sends a byte, also after it reconnects', { timeout: 60000 }, async () => {
  const tnc = await fake(() => {});
  const s = await start({ settings: { aprs: { kissOn: true, kissPort: tnc.port } } });
  await until('listening', async () => (await state(s, 'APRS receiver')).state === 'listening');
  assert.equal((await state(s, 'APRS receiver')).detail, 'Listening, nothing heard yet');
  tnc.send(Buffer.concat([Buffer.from([1, 2, 0xc0, 0xff, 0xc0, 0, 1, 0xc0]), kiss(ax25('Q2AAA', 'APRS', [], POS + '<img src=x onerror=alert(1)>'))]));
  await until('a station', async () => (await s.get('aprs')).stations.length === 1);
  const a = (await s.get<AprsReply>('aprs')).stations[0];
  assert.deepEqual([a.heard, a.comment], ['direct', '<img src=x onerror=alert(1)>']);
  assert.equal((await state(s, 'APRS receiver')).state, 'connected');
  tnc.drop();
  await until('it connects again', () => tnc.got.length === 2 && tnc.open.size === 1, 15000);
  tnc.send(kiss(ax25('Q2BBB', 'APRS', [], POS)));
  await until('both stations', async () => (await s.get('aprs')).stations.length === 2);
  assert.equal((await s.send('settings/aprs', 'PUT', { kissOn: false })).status, 200);
  await until('closed', () => tnc.open.size === 0);
  assert.deepEqual(tnc.got, ['', '']);
  assert.deepEqual([(await s.get('aprs')).stations, (await state(s, 'APRS receiver')).state], [[], 'off']);
});
test('the Internet link sends one line, with the rounded location, after the greeting', async () => {
  const is = await fake(() => {});
  const s = await start({ settings: { aprs: { isOn: true, server: '127.0.0.1', isPort: is.port, ssid: '5', kissOn: true, kissPort: 1 } } });
  await until('connected', () => is.open.size === 1);
  await sleep(300);
  assert.deepEqual(is.got, [''], 'it waits for the greeting');
  is.send('# test server\r\n');
  await until('login', () => is.got[0].endsWith('\n'));
  is.send('# logresp Q1TEST-5 unverified, server T2TEST\r\n# keepalive\r\nQ2AAA>APRS,qAR,Q4GATE:' + POS + '\r\n\xff\xfe bad\r\n' + 'x'.repeat(5000) + '\r\nQ2BBB>AP');
  is.send('RS,TCPIP*:>ok\r\n');
  await until('two stations', async () => (await s.get('aprs')).stations.length === 2);
  assert.deepEqual(is.got, ['user Q1TEST-5 pass -1 vers HamRadioIntel 0.2 filter r/41.2/-97.9/150\r\n']);
  assert.deepEqual([(await s.get('aprs')).stations.map((x: any) => x.heard), (await s.get('aprs')).counts], [[null, null], { parsed: 2, ignored: 1 }]);
  const l = await state(s, 'APRS Internet');
  assert.deepEqual([l.state, l.detail], ['connected', 'Q1TEST-5 at T2TEST, receive only']);
  await until('the other link has failed by itself', async () => (await state(s, 'APRS receiver')).state === 'waiting');
  // A display setting must not log in again.
  await s.send('settings/aprs', 'PUT', { fadeMinutes: 30 });
  await sleep(200);
  assert.equal(is.got.length, 1);
});
test('a refused login shows the reason and does not try again', async () => {
  const is = await fake((c) => { c.write('# test server\r\n'); c.once('data', () => c.end('# Login by user not allowed\r\n')); });
  const s = await start({ settings: { aprs: { isOn: true, server: '127.0.0.1', isPort: is.port } } });
  await until('blocked', async () => (await state(s, 'APRS Internet'))?.state === 'blocked');
  assert.match((await state(s, 'APRS Internet')).detail, /refused the login: Login by user not allowed/);
  assert.deepEqual((await s.get<AprsReply>('aprs')).down, ['APRS Internet']);
});
test('an example callsign makes no connection, and neither do links that are off', async () => {
  const is = await fake(() => {});
  const aprs = { server: '127.0.0.1', isPort: is.port, kissPort: is.port };
  const [example, off] = await Promise.all([start({ station: { callsign: 'N0CALL' }, settings: { aprs: { ...aprs, isOn: true } } }), start({ settings: { aprs } })]);
  await until('blocked', async () => (await state(example, 'APRS Internet'))?.state === 'blocked');
  assert.match((await state(example, 'APRS Internet')).detail, /N0CALL is not a real callsign/);
  await sleep(300);
  assert.deepEqual([is.got, await off.requests(), (await off.get('aprs')).stations], [[], [], []]);
});

test('text from the air stays text on the map and in the panel', async () => {
  Object.assign(globalThis, { innerWidth: 1200, localStorage: { getItem: () => null, setItem() {} } });
  const vite = await createServer({ server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
  after(() => vite.close());
  const load = <T,>(p: string) => vite.ssrLoadModule(p) as Promise<T>;
  // The map code first, as in the page: it loads the features itself.
  await load('/src/map/layers.ts');
  const { draw, feature } = await load<typeof import('../src/features/aprs/index.ts')>('/src/features/aprs/index.ts');
  const { AprsLists } = await load<typeof import('../src/features/aprs/AprsPanel.tsx')>('/src/features/aprs/AprsPanel.tsx');
  (await load<typeof import('../src/store.ts')>('/src/store.ts')).setState({ station: { lat: 41, lon: -98 } as any });
  // A link that is down is not "none now".
  const realFetch = globalThis.fetch;
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }) }) }, Path2D: class {} });
  const map: any = { hasImage: () => true, addSource() {}, addLayer() {}, getSource: () => ({ setData() {} }), getLayer: () => false };
  const store = await load<typeof import('../src/store.ts')>('/src/store.ts');
  store.setState({ settings: { aprs: { isOn: true, kissOn: false, fadeMinutes: 80 } } as any });
  let reply: object = { stations: [], objects: [], down: ['APRS Internet'] };
  globalThis.fetch = async () => new Response(JSON.stringify(reply));
  try {
    const h = feature.layers![0].make(map, 'aprs');
    await assert.rejects(h.update(), /APRS Internet is not connected/);
    reply = { stations: [], objects: [], down: [] };
    assert.equal(await h.update(), 0);
  } finally { globalThis.fetch = realFetch; }
  const bad = '<img src=x onerror=alert(1)>';
  const s = makeStore({ showMessages: true });
  const now = Date.now();
  s.add(radio('Q2AAA', ['Q3DIG*'], '!4100.  N/09800.  W-' + bad), 'radio', now);
  s.add(line('Q2BBB>APRS:;OLD      *092345z4100.00N/09800.00W>'), 'internet', now - 90 * MINUTE);
  s.add(line('Q2BBB>APRS::Q2AAA    :' + bad), 'internet', now);
  s.add(radio('Q2CCC', [], '>no position'), 'radio', now);
  const r = s.report(now);
  const f = draw(r, 80, now);
  assert.deepEqual(f.map((x) => [x.geometry.type, x.properties.t, x.properties.heard, x.properties.o]), [['Polygon', 'Q2AAA', 'via', 1], ['Point', 'Q2AAA', 'via', 1], ['Point', 'OLD', '', 0.4]]);
  assert.ok(f[1].properties.d.split('\n').includes(bad));
  assert.match(f[1].properties.d, /Heard by your receiver via Q3DIG, just now/);
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createElement } = await import('react');
  const html = renderToStaticMarkup(createElement(AprsLists, { data: r }));
  assert.ok(!html.includes('<img') && html.includes('&lt;img'), html);
  assert.match(html, /1 heard direct, 1 via a digipeater, 0 Internet only/);
});
