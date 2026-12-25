import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { startServer } from './helpers.ts';

const dir = await mkdtemp(path.join(os.tmpdir(), 'hri-log-'));
process.env.HRI_DATA_DIR = dir;
after(() => rm(dir, { recursive: true, force: true }));
type Log = typeof import('../server/adif.ts');
let n = 0;
/** A copy of the module with an empty memory, as after a restart. */
const load = (): Promise<Log> => import('../server/adif.ts?' + n++);
const FILE = path.join(dir, 'log.json');
let log: Log;
beforeEach(async () => { for (const f of ['log.json', 'credits.json', 'log.json.before-0.2']) await rm(path.join(dir, f), { force: true }); log = await load(); });

const rec = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => '<' + k + ':' + v.length + '>' + v).join('') + '<EOR>\n';
const adif = (program: string, ...r: Record<string, string>[]) => 'x<PROGRAMID:' + program.length + '>' + program + '<EOH>\n' + r.map(rec).join('');
const Q = { CALL: 'Q1TEST', QSO_DATE: '20260102', TIME_ON: '030400', BAND: '20m', MODE: 'FT8' };
const T = Date.UTC(2026, 0, 2, 3, 4);

test('reads state, country number, grids, frequency and confirmations', () => {
  const r = log.parseAdif(adif('Other', { ...Q, DXCC: '291', STATE: 'nh', GRIDSQUARE: 'FN42', VUCC_GRIDS: 'FN42,FN43, bad', FREQ: '14.075', LOTW_QSL_RCVD: 'Y', EQSL_QSL_RCVD: 'Y', APP_QRZLOG_STATUS: 'C', QSL_RCVD: 'Y' }));
  const [q] = r.qsos;
  assert.deepEqual([q.dxcc, q.state, q.vucc, q.mhz, q.confirmed], [291, 'NH', ['FN42', 'FN43'], 14.075, ['lotw', 'card', 'eqsl', 'qrz']]);
});
test('QSL_RCVD means LoTW only in a LoTW file, and uploads confirm nothing', () => {
  const c = (program: string, more: object) => log.parseAdif(adif(program, { ...Q, ...more })).qsos[0].confirmed;
  assert.deepEqual(c('LoTW', { QSL_RCVD: 'Y' }), ['lotw']);
  assert.deepEqual(c('Other', { QSL_RCVD: 'Y' }), ['card']);
  assert.deepEqual(c('Other', { QSL_RCVD: 'R', LOTW_QSL_SENT: 'Y', LOTW_QSL_RCVD: 'N', QRZCOM_QSO_UPLOAD_STATUS: 'Y', QRZCOM_QSO_DOWNLOAD_STATUS: 'Y', EQSL_QSL_SENT: 'Y', APP_QRZLOG_STATUS: 'N' }), []);
  assert.deepEqual(c('Other', { CREDIT_GRANTED: 'DXCC:card' }), ['card']);
  assert.deepEqual(c('Other', { CREDIT_GRANTED: 'DXCC:LOTW,WAS' }), ['credit']);
  assert.deepEqual(c('Other', { CREDIT_GRANTED: 'DXCC:CARD&LOTW' }), ['card', 'credit']);
  assert.deepEqual(c('Other', { CREDIT_GRANTED: 'CQWAZ_CW,IOTA:CARD' }), []);
});
test('a file that is not ADIF is refused', async () => {
  await assert.rejects(log.addAdif('<html><body>Sign in</body></html>'), /This is not an ADIF file\./);
  assert.deepEqual(await log.addAdif('header only <EOH>'), { added: 0, updated: 0, total: 0, skipped: 0, noLocation: 0, credits: 0 });
});
test('lengths counted in bytes do not swallow the next field', () => {
  const [q] = log.parseAdif('<EOH><NAME:5>José<CALL:6>Q1TEST<QSO_DATE:8>20260102<TIME_ON:4>0304<BAND:3>20m<EOR>').qsos;
  assert.equal(q.call, 'Q1TEST');
});
test('the same contact within two minutes is one record that only gains knowledge', async () => {
  assert.deepEqual([(await log.addAdif(adif('A', { ...Q, GRIDSQUARE: 'FN42', STATE: 'NH', LOTW_QSL_RCVD: 'Y' }))).added], [1]);
  const r = await log.addAdif(adif('B', { ...Q, TIME_ON: '030530', MODE: 'MFSK', SUBMODE: 'FT8', DXCC: '291', QSL_RCVD: 'Y' }));
  assert.deepEqual([r.added, r.updated, r.total], [0, 1, 1]);
  const [q] = await log.qsos();
  assert.deepEqual([q.grid, q.state, q.dxcc, q.confirmed, q.time], ['FN42', 'NH', 291, ['lotw', 'card'], T]);
  assert.equal((await log.addAdif(adif('B', { ...Q, DXCC: '291' }))).updated, 0, 'nothing new');
  const more = await log.addAdif(adif('C', { ...Q, TIME_ON: '030601' }, { ...Q, BAND: '40m' }, { ...Q, MODE: 'CW' }, { ...Q, CALL: 'Q2TEST' }));
  assert.equal(more.added, 4, 'over two minutes, another band, another mode, another call');
});
test('modes that mean the same', () => {
  for (const [a, b] of [['SSB', 'USB'], ['LSB', 'usb'], ['FT4', 'MFSK'], ['', 'CW'], ['PSK31', 'PSK'], ['DATA', 'FT8'], ['PHONE', 'SSB']]) assert.ok(log.sameMode(a, b), a + ' ' + b);
  for (const [a, b] of [['SSB', 'CW'], ['FT4', 'FT8'], ['FT4', 'JS8'], ['DATA', 'CW'], ['PHONE', 'FT8']]) assert.ok(!log.sameMode(a, b), a + ' ' + b);
});
test('contacts with no location are kept', async () => {
  const r = await log.addAdif(adif('A', Q));
  assert.deepEqual([r.added, r.noLocation, r.skipped], [1, 1, 0]);
  assert.deepEqual([(await log.qsos())[0].lat, (await log.qsos())[0].grid], [null, '']);
  await log.saveQsos([{ call: 'Q1TEST', time: T, band: '20m', mode: 'FT8', grid: 'FN42' }], 'test');
  assert.equal((await log.qsos())[0].lat, 42.5);
});
test('LoTW card credits are credits, not contacts', async () => {
  const r = await log.addAdif(adif('LoTW qslcards.php', { DXCC: '291', BAND: '20M', MODE: 'CW' }, { DXCC: '291', BAND: '20M', MODE: 'CW' }, { BAND: '20M' }));
  assert.deepEqual([r.total, r.credits, r.skipped], [0, 1, 1]);
  assert.deepEqual(await (await load()).credits(), [{ dxcc: 291, band: '20m', mode: 'CW' }]);
});
test('a log from version 0.1 loads, and is copied once', async () => {
  const old = JSON.stringify([{ call: 'Q1TEST', time: T, band: '20m', mode: 'FT8', lat: 42.5, lon: -71, grid: 'FN42', country: 'Examplia' }]);
  await writeFile(FILE, old);
  const [q] = await log.qsos();
  assert.deepEqual([q.dxcc, q.state, q.vucc, q.confirmed, q.lat], [null, '', [], [], 42.5]);
  await log.addAdif(adif('A', { ...Q, STATE: 'NH' }));
  assert.equal(await readFile(FILE + '.before-0.2', 'utf8'), old);
  const [now] = await (await load()).qsos();
  assert.deepEqual([now.state, now.country, now.grid], ['NH', 'Examplia', 'FN42']);
});
test('a damaged log is reported and left alone', async () => {
  await writeFile(FILE, '[{"call":');
  await assert.rejects(log.qsos(), /could not be read/);
  await assert.rejects(log.addAdif(adif('A', Q)), /could not be read/);
  assert.equal(await readFile(FILE, 'utf8'), '[{"call":');
});
test('taking back what a program added', async () => {
  const q = { call: 'Q1TEST', time: T, band: '20m', mode: 'CW' };
  await log.saveQsos([q], 'one', ['a']);
  await log.saveQsos([q], 'two', ['b']);
  assert.equal(await log.removeQso('one', 'zzz'), false);
  assert.equal(await log.removeQso('one', 'a'), true);
  assert.deepEqual((await log.qsos()).map((x) => x.sources), [{ two: 'b' }]);
  await log.saveQsos([{ ...q, confirmed: ['lotw'] }], 'two', ['c']);
  await log.removeQso('two', 'b');
  await log.removeQso('two', 'c');
  assert.equal((await log.qsos()).length, 1, 'confirmed, so it stays');
  await log.saveQsos([{ ...q, band: '40m' }], 'one', ['d']);
  await log.removeQso('one', 'd');
  assert.equal((await log.qsos()).length, 1);
});
test('saves at the same time are all kept', async () => {
  await Promise.all(Array.from({ length: 20 }, (_, i) => log.saveQsos([{ call: 'Q' + i + 'TEST', time: T, band: '20m', mode: 'CW' }], 'test')));
  assert.equal((await (await load()).qsos()).length, 20);
});
test('import through the server', async () => {
  const s = await startServer();
  try {
    const r = await s.send('log', 'POST', { adif: adif('A', Q, { ...Q, BAND: '40m', GRIDSQUARE: 'FN42' }) });
    assert.deepEqual([r.json.added, r.json.noLocation], [2, 1]);
    assert.equal((await s.send('log', 'POST', { adif: '<html>' })).json.error, 'This is not an ADIF file.');
    assert.equal((await s.get('log')).length, 2);
  } finally { await s.stop(); }
});
