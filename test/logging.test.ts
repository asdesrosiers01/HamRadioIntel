// Logging programs, all simulated. Every callsign is invented.
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { detailsFor, n3fjpMessages, parseEntered } from '../server/features/logging/n3fjp.ts';
import { parseN1mm } from '../server/features/logging/n1mm.ts';
import { bandFromText, bandName, cleanCall, cleanGrid } from '../server/links/receive.ts';
import { parseWsjtx } from '../server/links/wsjtx.ts';
import { freeTcp, freeUdp, listen, sendUdp, sleep, startServer, u32, until, wsjtxPacket, wsjtxText as text, type StartOptions, type TestServer } from './helpers.ts';

const servers: TestServer[] = [];
const start = async (o?: StartOptions) => { const s = await startServer(o); servers.push(s); return s; };
after(async () => { for (const s of servers) await s.stop(); });
const u64 = (v: number) => { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v)); return b; };
const link = async (s: TestServer, name: string) => (await s.get('equipment')).links.find((l: any) => l.name === name);
const stats = async (s: TestServer, name: string) => (await s.get('logging')).links.find((l: any) => l.name === name);
const log = (s: TestServer): Promise<any[]> => s.get('log');
/** A folder whose log cannot be read. */
async function badLog() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hri-'));
  await mkdir(path.join(dir, 'data'));
  await writeFile(path.join(dir, 'data', 'log.json'), '[{"call":');
  return dir;
}
/** A sender that keeps its socket and counts what comes back. */
async function sender(port: number) {
  const s = dgram.createSocket('udp4');
  let bytes = 0;
  s.on('message', (b) => { bytes += b.length; });
  await new Promise<void>((r) => s.bind(0, '127.0.0.1', r));
  return { send: (b: Buffer | string) => new Promise((r) => s.send(b, port, '127.0.0.1', r)), bytes: () => bytes, close: () => s.close() };
}

// --- WSJT-X and JTDX --------------------------------------------------------------------------------
const T = Date.UTC(2026, 0, 2, 3, 4, 5);
const when = (t: number, kind = 1, offset = 0) => Buffer.concat([u64(Math.floor(t / 86400000) + 2440588), u32(t % 86400000), Buffer.from([kind]), ...(kind === 2 ? [u32(offset)] : [])]);
const logged = (o: { call?: string; grid?: string; on?: Buffer; hz?: number; more?: Buffer[] } = {}) => wsjtxPacket(5, when(T + 60000), text(o.call ?? 'Q1TEST'), text(o.grid ?? 'EN10'), u64(o.hz ?? 14074000), text('FT8'),
  text('-10'), text('-12'), text('50'), u32(-1), u32(-1), o.on ?? when(T), u32(-1), text('N0CALL'), text('EN11'), ...(o.more ?? []));
const adif = (time = '030405') => wsjtxPacket(12, text('<EOH><CALL:6>Q1TEST<QSO_DATE:8>20260102<TIME_ON:6>' + time + '<BAND:3>20m<MODE:3>FT8<GRIDSQUARE:4>EN10<EOR>'));

test('a logged contact parses in the length of JTDX and of WSJT-X, with the right time', () => {
  const good = { type: 'logged', call: 'Q1TEST', grid: 'EN10', mhz: 14.074, mode: 'FT8', time: T };
  assert.deepEqual(parseWsjtx(logged()), good);
  assert.deepEqual(parseWsjtx(logged({ more: [text(''), text(''), text('F2')] })), good);
  assert.equal(parseWsjtx(logged({ on: when(T - 5 * 3600000, 2, -5 * 3600) })).time, T);
  const d = new Date(T);
  const wall = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
  assert.equal(parseWsjtx(logged({ on: when(wall, 0) })).time, T, 'time of this computer');
  for (const on of [when(T, 3), when(T, 9), Buffer.concat([u64(-1), u32(0), Buffer.from([1])]), Buffer.concat([u64(2461043), u32(-1), Buffer.from([1])])]) assert.throws(() => parseWsjtx(logged({ on })));
});
test('a message cut short anywhere throws or gives nothing, and never a wrong contact', () => {
  const whole = logged();
  const end = whole.length - (4 + 6) - (4 + 4) - 4; // operator, own call and own grid are not needed
  for (let n = 0; n < end; n++) { let m: any = null; try { m = parseWsjtx(whole.subarray(0, n)); } catch { /* as it should */ } assert.equal(m, null, n + ' bytes'); }
});
test('calls, grids and bands are checked', () => {
  assert.deepEqual(['q1test/p', 'Q1 TEST', '<...>', '', '/', 'A'.repeat(16)].map(cleanCall), ['Q1TEST/P', null, null, null, null, null]);
  assert.deepEqual(['EN10', 'EN10ab', 'RR73', 'EN', 'ZZ99', ''].map(cleanGrid), ['EN10', 'EN10ab', '', '', '', '']);
  assert.deepEqual([14.074, 1296.1, 0.4742, 9.5, 0].map(bandName), ['20m', '23cm', '630m', '', '']);
  assert.deepEqual(['20', '20m', '1.25', '1,25', '.70', '70', '70CM', '', 'x', '-1'].map(bandFromText), ['20m', '20m', '1.25m', '1.25m', '70cm', '70cm', '70cm', '', '', '']);
});
test('both forms of one contact give one record, decodes keep their grid, and nothing is sent back', async () => {
  const port = await freeUdp();
  const s = await start({ integrations: { wsjtx: { enabled: true, port } } });
  await until('listening', async () => (await link(s, 'WSJT-X')).state === 'listening');
  const page = await s.live();
  const from = await sender(port);
  await from.send(logged());
  await from.send(adif());
  await from.send(adif('030435'));
  await from.send(logged({ call: 'Q2TEST', grid: '', hz: 1296100000 }));
  await from.send(logged({ call: 'not a call' }));
  await from.send(logged({ on: when(T, 3) }));
  await from.send(wsjtxPacket(12, text('nonsense')));
  // Contacts that come while the log is being written share the next write, so the number of messages varies.
  await until('both contacts', async () => page.named('log').length > 0 && (await log(s)).length === 2);
  await until('the bad ones are counted', async () => (await stats(s, 'WSJT-X')).ignored === 3);
  const all = (await log(s)).sort((a, b) => a.call.localeCompare(b.call));
  assert.deepEqual(all.map((q) => [q.call, q.band, q.mode, q.time, q.grid, q.lat, q.sources]), [
    ['Q1TEST', '20m', 'FT8', T, 'EN10', 40.5, { wsjtx: '' }], ['Q2TEST', '23cm', 'FT8', T, '', null, { wsjtx: '' }],
  ]);
  const st = await stats(s, 'WSJT-X');
  assert.deepEqual([st.count, st.last.call, st.error], [2, 'Q2TEST', '']);
  const decode = (m: string) => from.send(wsjtxPacket(2, Buffer.from([1]), u32(0), u32(-5), Buffer.alloc(8), u32(900), text('~'), text(m)));
  for (const m of ['CQ Q1TEST EN10  ', 'CQ  Q1TEST   EN10', 'N0CALL Q1TEST RR73', 'EN10', '']) await decode(m);
  await until('decodes', () => page.named('decode').length === 5);
  assert.deepEqual(page.named('decode').map((d) => [d.call, d.grid]), [['Q1TEST', 'EN10'], ['Q1TEST', 'EN10'], [null, null], [null, 'EN10'], [null, null]]);
  assert.equal(from.bytes(), 0);
  from.close();
});
test('a contact that cannot be saved is named on the link, once, until it is saved after all', async () => {
  const port = await freeUdp();
  const dir = await badLog();
  const s = await start({ dir, integrations: { wsjtx: { enabled: true, port } } });
  const page = await s.live();
  await sendUdp(port, logged());
  await until('the message', async () => /A contact was not saved at .*could not be read.*It was with Q1TEST\./.test((await link(s, 'WSJT-X')).detail));
  await sendUdp(port, adif());
  await sleep(300);
  assert.equal(page.named('log').length, 1, 'one contact is lost, not two');
  await rm(path.join(dir, 'data', 'log.json'));
  await sendUdp(port, adif());
  await until('the message ends', async () => (await link(s, 'WSJT-X')).detail === undefined);
  assert.equal((await log(s)).length, 1);
});

test('many contacts in one message are one write, with a limit', async () => {
  const port = await freeUdp();
  const s = await start({ integrations: { wsjtx: { enabled: true, port } } });
  await until('listening', async () => (await link(s, 'WSJT-X')).state === 'listening');
  const page = await s.live();
  const many = (n: number, day: string) => wsjtxPacket(12, text('<EOH>' + Array.from({ length: n }, (_, i) => '<CALL:5>Q' + (1000 + i) + '<QSO_DATE:8>' + day + '<BAND:3>20m<EOR>').join('')));
  await sendUdp(port, many(80, '20260102'));
  await until('80 contacts', async () => (await log(s)).length === 80);
  assert.deepEqual(page.named('log').map((r) => r.added), [80], 'one write');
  await sendUdp(port, many(130, '20260103'));
  await until('the first 100', async () => (await log(s)).length === 180);
  assert.match((await stats(s, 'WSJT-X')).error, /^30 contacts in one message were not saved/);
});

// --- N1MM Logger+ -----------------------------------------------------------------------------------
const xml = (root: string, o: Record<string, string> = {}) => '<?xml version="1.0" encoding="utf-8"?>\n<' + root + '>' + Object.entries({ mycall: 'N0CALL', call: 'Q1TEST', timestamp: '2026-01-02 03:04:05', rxfreq: '352519', txfreq: '352519', band: '3,5', mode: 'CW', ID: 'id-1', section: 'KS', ...o }).map(([k, v]) => '<' + k + '>' + v + '</' + k + '>').join('') + '</' + root + '>';

test('N1MM: contacts parse, also when untidy', () => {
  const m = parseN1mm(Buffer.from(xml('contactinfo', { IsOriginal: 'False' })))!;
  assert.deepEqual([m.type, m.id, m.qso], ['new', 'id-1', { call: 'Q1TEST', time: T, band: '80m', mode: 'CW', mhz: 3.52519, grid: '' }]);
  const odd = parseN1mm(Buffer.from('< contactinfo >\n<call> q1test <band>3,5</band><timestamp>2026-01-02  03:04:05<txfreq/><rxfreq> 1407400 </ rxfreq><mode>USB</mode><gridsquare>EN10</gridsquare><ID>a&amp;b&#33;&#x21;&#99999999;</ID>'))!;
  assert.deepEqual([odd.id, odd.qso], ['a&b!!&#99999999;', { call: 'Q1TEST', time: T, band: '20m', mode: 'SSB', mhz: 14.074, grid: 'EN10' }]);
  for (const root of ['lookupinfo', 'RadioInfo', 'AppInfo', 'spot', 'dynamicresults', 'constructor']) assert.equal(parseN1mm(Buffer.from(xml(root))), null, root);
  const bad = [Buffer.alloc(70 * 1024, xml('contactinfo')), Buffer.from(''), Buffer.from([0, 255, 254]), ...([{ call: '' }, { call: 'Q1 TEST' }, { call: 'A'.repeat(16) }, { timestamp: '' }, { timestamp: '2026-02-30 00:00:00' }, { timestamp: '2026-01-02 25:00:00' }] as Record<string, string>[]).map((o) => Buffer.from(xml('contactinfo', o)))];
  bad.forEach((b, i) => assert.throws(() => parseN1mm(b), Error, 'bad packet ' + i));
  assert.equal(parseN1mm(Buffer.from(xml('contactinfo', { rxfreq: 'x', txfreq: '-5' })))!.qso!.band, '');
});
test('N1MM: new, repeated, edited and deleted contacts', async () => {
  const port = await freeUdp();
  const s = await start({ settings: { logging: { n1mmOn: true, n1mmPort: port } } });
  await until('listening', async () => (await link(s, 'N1MM Logger+')).state === 'listening');
  const from = await sender(port);
  const send = (root: string, o?: Record<string, string>) => from.send(xml(root, o));
  await send('lookupinfo', { call: 'Q9TEST', ID: 'typed' });
  await send('contactinfo', { IsOriginal: 'False' });
  await send('contactinfo');
  await send('contactinfo', { timestamp: '2026-01-02 05:00:00' }); // the same ID again
  await send('contactinfo', { call: 'Q2TEST', ID: 'id-2' });
  await send('contactinfo', { call: 'Q3TEST', ID: 'id-3' });
  await send('contactinfo', { call: 'Q4TEST', ID: 'id-4' });
  await until('four contacts', async () => (await log(s)).length === 4);
  assert.equal((await link(s, 'N1MM Logger+')).state, 'connected');
  assert.deepEqual((await log(s)).map((q) => q.call).sort(), ['Q1TEST', 'Q2TEST', 'Q3TEST', 'Q4TEST']);
  assert.equal((await log(s))[0].band, '80m');
  // Q3TEST is in an imported file as well.
  await s.send('log', 'POST', { adif: '<EOH><CALL:6>Q3TEST<QSO_DATE:8>20260102<TIME_ON:6>030400<BAND:3>80m<MODE:2>CW<EOR>' });

  const deleted = Date.now();
  await send('contactdelete');
  await send('contactreplace', { call: 'Q1FIXED', oldcall: 'Q1TEST', oldtimestamp: '2026-01-02 03:04:05' });
  await send('contactdelete', { call: 'Q4TEST', ID: 'id-4' });
  await send('contactreplace', { call: 'Q4FIXED', ID: 'id-4-new', oldcall: 'Q4TEST', oldtimestamp: '2026-01-02 03:04:05' });
  await send('contactdelete', { call: 'Q2TEST', ID: 'id-2' });
  await send('contactdelete', { call: 'Q3TEST', ID: 'id-3' });
  await send('contactdelete', { call: 'Q8TEST', ID: 'never seen' });
  await send('contactinfo', { call: '' });
  const calls = async () => (await log(s)).map((q) => q.call).sort().join();
  await until('both edits', async () => (await calls()) === 'Q1FIXED,Q2TEST,Q3TEST,Q4FIXED');
  await until('the delete', async () => (await calls()) === 'Q1FIXED,Q3TEST,Q4FIXED');
  assert.ok(Date.now() - deleted > 4900, 'a delete waits');
  await until('the import alone', async () => (await log(s)).find((q) => q.call === 'Q3TEST').sources.n1mm === undefined);
  await sleep(500);
  assert.equal(await calls(), 'Q1FIXED,Q3TEST,Q4FIXED');
  const st = await stats(s, 'N1MM Logger+');
  assert.deepEqual([st.count, st.ignored, st.error], [4, 1, '']);
  assert.equal(from.bytes(), 0);
  from.close();
});
test('N1MM: a port in use is named and used when free, and a failed save is shown', async () => {
  const port = await freeUdp();
  const other = dgram.createSocket('udp4');
  await new Promise<void>((r) => other.bind({ port, address: '127.0.0.1', exclusive: true }, r));
  const s = await start({ dir: await badLog(), settings: { logging: { n1mmOn: true, n1mmPort: port } } });
  await until('waiting', async () => { const l = await link(s, 'N1MM Logger+'); return l.state === 'waiting' && l.detail.includes('UDP port ' + port); });
  await new Promise<void>((r) => other.close(() => r()));
  await until('listening', async () => (await link(s, 'N1MM Logger+')).state === 'listening');
  await sendUdp(port, Buffer.from(xml('contactinfo')));
  await until('the error', async () => /not saved .*Q1TEST/.test((await link(s, 'N1MM Logger+')).detail));
  await s.send('settings/logging', 'PUT', { n1mmPort: 13064 });
  await until('refused', async () => (await link(s, 'N1MM Logger+')).state === 'blocked');
  await s.send('settings/logging', 'PUT', { n1mmOn: false });
  await until('off', async () => (await link(s, 'N1MM Logger+')).state === 'off');
  assert.deepEqual((await s.get('logging')).links, []);
});

// --- N3FJP ------------------------------------------------------------------------------------------
const PROGRAM = '<CMD><PROGRAM></CMD>\r\n';
const LAST = '<CMD><LIST><INCLUDEALL><VALUE>1</VALUE></CMD>\r\n';
const cmd = (name: string, o: Record<string, string> = {}) => '<CMD><' + name + '>' + Object.entries(o).map(([k, v]) => '<' + k + '>' + v + '</' + k + '>').join('') + '</CMD>\r\n';
const entered = (call: string, o: Record<string, string> = {}) => cmd('ENTEREVENT', { QSOCOUNT: '7', CALL: call, BAND: '20', MODE: 'CW', MODETEST: 'CW', COUNTRY: 'Testland', DXCC: '291', QSO_DATE: '20260102', TIME_ON: '030405', ...o });

test('N3FJP: messages together, split, cut short and without an end', () => {
  const got: string[] = [];
  let over = 0;
  const read = n3fjpMessages((b) => got.push(b), () => over++);
  read('junk<CMD><A></CMD>\r\n<CMD><B></CMD>');
  for (const part of ['<C', 'MD><C></C', 'MD>']) read(part);
  read('<CMD><cut <CMD><D></CMD></CMD>');
  read('<CMD>' + 'x'.repeat(1024 * 1024));
  read('</CMD><CMD><E></CMD>');
  assert.deepEqual([got, over], [['<A>', '<B>', '<C>', '<D>', '<E>'], 1]);
  // Many ends after a long text without a start took 14 seconds.
  const slow = n3fjpMessages(() => {});
  slow('x'.repeat(983040));
  const from = Date.now();
  slow('</CMD>'.repeat(10922));
  assert.ok(Date.now() - from < 1000, Date.now() - from + ' ms');
});
test('N3FJP: entered contacts are checked, and details are used only for the same contact', () => {
  const { id, qso } = parseEntered(entered('q1test'));
  assert.deepEqual([id, qso], ['Q1TEST 20260102 030405', { call: 'Q1TEST', time: T, band: '20m', mode: 'CW', country: 'Testland', dxcc: 291 }]);
  assert.equal(parseEntered(entered('Q1TEST', { TIME_ON: '03:04', QSO_DATE: '2026/01/02' })).qso.time, T - 5000);
  for (const o of [{ CALL: '' }, { QSO_DATE: '' }, { TIME_ON: '' }, { TIME_ON: '9999' }, { QSO_DATE: '20261301' }] as Record<string, string>[]) assert.throws(() => parseEntered(entered('Q1TEST', o)));
  const last = (o: Record<string, string>) => detailsFor(qso, cmd('LISTRESPONSE', o));
  assert.deepEqual(last({ CALL: 'Q1TEST', GRID: 'EN10', STATE: 'ks', FREQUENCY: '14.025' }), { grid: 'EN10', state: 'KS', mhz: 14.025, band: '20m' });
  assert.deepEqual(last({ CALL: 'Q1TEST', GRIDSQUARE: 'nowhere', FREQ: '7.025' }), {}, 'a frequency on another band is not used');
  assert.equal(last({ CALL: 'Q2TEST', GRID: 'EN10' }), null);
  assert.equal(last({ CALL: 'Q1TEST', BAND: '40', GRID: 'EN10' }), null);
});
test('N3FJP: a full session with a reconnect, in which only two fixed texts are sent', async () => {
  const sent: string[] = [];
  const socks: net.Socket[] = [];
  const write = (t: string) => socks.at(-1)!.write(t);
  let last = '';
  const fake = net.createServer((c) => {
    const n = sent.push('') - 1;
    socks.push(c);
    c.on('error', () => {});
    c.on('data', (d) => {
      sent[n] += d.toString('latin1');
      if (d.includes('PROGRAM')) c.write(cmd('PROGRAMRESPONSE', { PGM: 'Test Log', VER: '1.0', APIVER: '9' }));
      if (d.includes('LIST') && last) c.write(last);
    });
  });
  const port = await freeTcp();
  const s = await start({ settings: { logging: { n3fjpOn: true, n3fjpPort: port } } });
  try {
    await until('no answer yet', async () => (await link(s, 'N3FJP')).state === 'waiting');
    await listen(fake, port);
    await until('connected', async () => (await link(s, 'N3FJP')).detail === 'Test Log 1.0');
    assert.deepEqual(sent, [PROGRAM]);

    // A call that was only typed, and two messages in one packet.
    last = cmd('LISTRESPONSE', { CALL: 'Q1TEST', GRIDSQUARE: 'EN10', STATE: 'KS', FREQ: '14.0251', TIME_ON: '03:04' });
    write(cmd('CALLTABEVENT', { CALL: 'Q9TEST', BAND: '20', MODE: 'CW' }) + entered('Q1TEST'));
    await until('with details', async () => (await log(s)).length === 1);
    const [q] = await log(s);
    assert.deepEqual([q.call, q.grid, q.state, q.mhz, q.dxcc, q.sources], ['Q1TEST', 'EN10', 'KS', 14.0251, 291, { n3fjp: 'Q1TEST 20260102 030405' }]);
    assert.equal(sent[0], PROGRAM + LAST);

    // One message in three packets. The last contact is still the earlier one, so the event is saved alone.
    const m = entered('Q2TEST');
    for (const part of [m.slice(0, 3), m.slice(3, 60), m.slice(60)]) { write(part); await sleep(30); }
    await until('alone', async () => (await log(s)).length === 2);
    const alone = (await log(s)).find((x) => x.call === 'Q2TEST');
    assert.deepEqual([alone.grid, alone.state, alone.lat, alone.mhz], ['', '', null, undefined]);
    assert.equal(sent[0], PROGRAM + LAST.repeat(4), 'asked once and tried twice more');

    write(cmd('EDITDELETEEVENT') + entered('Q3TEST', { QSO_DATE: 'soon' }) + entered('Q3TEST'));
    await until('the change is shown', async () => (await link(s, 'N3FJP')).detail.includes('A contact was changed in N3FJP. Import your log again'));
    socks[0].destroy(); // while the details are being waited for
    await until('saved all the same', async () => (await log(s)).some((x) => x.call === 'Q3TEST'));
    await until('connected again', () => sent.length === 2 && sent[1] === PROGRAM);
    write(entered('Q1TEST', { TIME_ON: '030500' }));
    await until('the same contact asked for', () => sent[1] === PROGRAM + LAST);
    await sleep(300);
    const st = await stats(s, 'N3FJP');
    assert.deepEqual([(await log(s)).length, st.count, st.ignored], [3, 3, 1]);
    assert.equal(sent[1], PROGRAM + LAST);
    assert.ok(sent[0].startsWith(PROGRAM) && sent[0].slice(PROGRAM.length).replaceAll(LAST, '') === '', 'nothing else was sent');
  } finally { for (const c of socks) c.destroy(); fake.close(); }
});
test('N3FJP: a failed save is shown on the link, and the other links go on', async () => {
  const socks: net.Socket[] = [];
  const fake = net.createServer((c) => { socks.push(c); c.on('error', () => {}); c.on('data', () => {}); });
  const port = await listen(fake);
  const udp = await freeUdp();
  const s = await start({ dir: await badLog(), settings: { logging: { n3fjpOn: true, n3fjpPort: port, n1mmOn: true, n1mmPort: udp } } });
  try {
    await until('connected', async () => (await link(s, 'N3FJP')).state === 'connected');
    await until('accepted', () => socks.length === 1);
    socks[0].write(entered('Q1TEST'));
    await until('the error', async () => /not saved .*Q1TEST/.test((await link(s, 'N3FJP')).detail));
    assert.equal((await link(s, 'N1MM Logger+')).state, 'listening');
  } finally { for (const c of socks) c.destroy(); fake.close(); }
});

test('with the default settings no link is started', async () => {
  const s = await start();
  await sleep(300);
  assert.deepEqual((await s.get('logging')).links, []);
  assert.ok(!(await s.get('equipment')).links.some((l: any) => /N1MM|N3FJP/.test(l.name)));
});
test('the same contact from two programs is one record, and stays when one of them deletes it', async () => {
  const [a, b] = [await freeUdp(), await freeUdp()];
  const s = await start({ integrations: { wsjtx: { enabled: true, port: a } }, settings: { logging: { n1mmOn: true, n1mmPort: b } } });
  await until('listening', async () => (await link(s, 'N1MM Logger+')).state === 'listening' && (await link(s, 'WSJT-X')).state === 'listening');
  await sendUdp(a, logged());
  await sendUdp(b, Buffer.from(xml('contactinfo', { rxfreq: '1407400', txfreq: '1407400', mode: 'FT8' })));
  await until('merged', async () => { const [q, more] = await log(s); return !more && Object.keys(q.sources).sort().join() === 'n1mm,wsjtx'; });
  await sendUdp(b, Buffer.from(xml('contactdelete')));
  await until('taken back', async () => (await log(s))[0].sources.n1mm === undefined);
  assert.equal((await log(s)).length, 1);
});
