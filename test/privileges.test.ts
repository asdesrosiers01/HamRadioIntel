// Tuning limits, against tables written from the CFR text, and the radio link against a simulated radio.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import { test } from 'node:test';
import { mayRigSend } from '../server/links/rig.ts';
import { section } from '../shared/features/privileges.ts';
import { parseSection } from '../shared/sections.ts';
import { CHOOSE_CLASS, planTune, type Licence } from '../shared/privileges.ts';
import { createServer } from 'vite';
import { STATION, freeUdp, listen, sendUdp, sleep, startServer, until, u32, wsjtxPacket, wsjtxText } from './helpers.ts';

const plan = (mhz: number, mode?: string, licence: Licence = 'general', more: { info?: string; extraMarginHz?: number } = {}) => planTune({ mhz, mode, licence, extraMarginHz: 0, ...more });
const ok = (...a: Parameters<typeof plan>) => plan(...a).ok;

// Lowest and highest dial in Hz that must pass, by class and mode. DATA is USB data.
type Edges = Record<string, [number, number][]>;
const VHF: Edges = {
  CW: [[50_000_500, 53_999_500], [144_000_500, 147_999_500], [222_000_500, 224_999_500], [420_000_500, 449_999_500], [902_000_500, 927_999_500]],
  USB: [[50_100_000, 53_996_000], [144_100_000, 147_996_000], [222_000_000, 224_996_000], [420_000_000, 449_996_000], [902_000_000, 927_996_000]],
  LSB: [[50_104_000, 54_000_000], [144_104_000, 148_000_000], [222_004_000, 225_000_000], [420_004_000, 450_000_000], [902_004_000, 928_000_000]],
  DATA: [[50_100_000, 53_997_000], [144_100_000, 147_997_000], [222_000_000, 224_997_000], [420_000_000, 449_997_000], [902_000_000, 927_997_000]],
  PKTLSB: [[50_103_000, 54_000_000], [144_103_000, 148_000_000], [222_003_000, 225_000_000], [420_003_000, 450_000_000], [902_003_000, 928_000_000]],
  RTTY: [[50_103_000, 53_997_000], [144_103_000, 147_997_000], [222_003_000, 224_997_000], [420_003_000, 449_997_000], [902_003_000, 927_997_000]],
  AM: [[50_105_000, 53_995_000], [144_105_000, 147_995_000], [222_005_000, 224_995_000], [420_005_000, 449_995_000], [902_005_000, 927_995_000]],
  FM: [[50_110_000, 53_990_000], [144_110_000, 147_990_000], [222_010_000, 224_990_000], [420_010_000, 449_990_000], [902_010_000, 927_990_000]],
};
const HF: Record<Exclude<Licence, 'none'>, Edges> = {
  general: {
    CW: [[1_800_500, 1_999_500], [3_525_500, 3_599_500], [3_800_500, 3_999_500], [7_025_500, 7_124_500], [7_175_500, 7_299_500], [10_100_500, 10_149_500], [14_025_500, 14_149_500], [14_225_500, 14_349_500],
      [18_068_500, 18_167_500], [21_025_500, 21_199_500], [21_275_500, 21_449_500], [24_890_500, 24_989_500], [28_000_500, 29_699_500]],
    LSB: [[1_804_000, 2_000_000], [3_804_000, 4_000_000], [7_179_000, 7_300_000], [14_229_000, 14_350_000], [18_114_000, 18_168_000], [21_279_000, 21_450_000], [24_934_000, 24_990_000], [28_304_000, 29_700_000]],
    USB: [[1_800_000, 1_996_000], [3_800_000, 3_996_000], [7_175_000, 7_296_000], [14_225_000, 14_346_000], [18_110_000, 18_164_000], [21_275_000, 21_446_000], [24_930_000, 24_986_000], [28_300_000, 29_696_000]],
    DATA: [[1_800_000, 1_997_000], [3_525_000, 3_597_000], [7_025_000, 7_122_000], [10_100_000, 10_147_000], [14_025_000, 14_147_000], [18_068_000, 18_107_000], [21_025_000, 21_197_000], [24_890_000, 24_927_000], [28_000_000, 28_297_000]],
    PKTLSB: [[1_803_000, 2_000_000], [3_528_000, 3_600_000], [7_028_000, 7_125_000], [10_103_000, 10_150_000], [14_028_000, 14_150_000], [18_071_000, 18_110_000], [21_028_000, 21_200_000], [24_893_000, 24_930_000], [28_003_000, 28_300_000]],
    RTTY: [[1_803_000, 1_997_000], [3_528_000, 3_597_000], [7_028_000, 7_122_000], [10_103_000, 10_147_000], [14_028_000, 14_147_000], [18_071_000, 18_107_000], [21_028_000, 21_197_000], [24_893_000, 24_927_000], [28_003_000, 28_297_000]],
    AM: [[1_805_000, 1_995_000], [3_805_000, 3_995_000], [7_180_000, 7_295_000], [14_230_000, 14_345_000], [18_115_000, 18_163_000], [21_280_000, 21_445_000], [24_935_000, 24_985_000], [28_305_000, 29_695_000]],
    FM: [[29_010_000, 29_690_000]],
  },
  advanced: {}, extra: {},
  technician: {
    CW: [[3_525_500, 3_599_500], [7_025_500, 7_124_500], [21_025_500, 21_199_500], [28_000_500, 28_499_500]],
    LSB: [[28_304_000, 28_500_000]], USB: [[28_300_000, 28_496_000]], DATA: [[28_000_000, 28_297_000]], PKTLSB: [[28_003_000, 28_300_000]], RTTY: [[28_003_000, 28_297_000]], AM: [], FM: [],
  },
};
// Advanced and Extra differ from General only on 80, 40, 20 and 15 m.
const others = (m: string) => HF.general[m].filter(([lo]) => ![3, 7, 14, 21].includes(Math.floor(lo / 1e6)));
const upper: Record<string, Edges> = {
  advanced: {
    CW: [[3_525_500, 3_599_500], [3_700_500, 3_999_500], [7_025_500, 7_299_500], [14_025_500, 14_149_500], [14_175_500, 14_349_500], [21_025_500, 21_199_500], [21_225_500, 21_449_500]],
    LSB: [[3_704_000, 4_000_000], [7_129_000, 7_300_000], [14_179_000, 14_350_000], [21_229_000, 21_450_000]],
    USB: [[3_700_000, 3_996_000], [7_125_000, 7_296_000], [14_175_000, 14_346_000], [21_225_000, 21_446_000]],
    DATA: [[3_525_000, 3_597_000], [7_025_000, 7_122_000], [14_025_000, 14_147_000], [21_025_000, 21_197_000]],
    PKTLSB: [[3_528_000, 3_600_000], [7_028_000, 7_125_000], [14_028_000, 14_150_000], [21_028_000, 21_200_000]],
    RTTY: [[3_528_000, 3_597_000], [7_028_000, 7_122_000], [14_028_000, 14_147_000], [21_028_000, 21_197_000]],
    AM: [[3_705_000, 3_995_000], [7_130_000, 7_295_000], [14_180_000, 14_345_000], [21_230_000, 21_445_000]], FM: [],
  },
  extra: {
    CW: [[3_500_500, 3_999_500], [7_000_500, 7_299_500], [14_000_500, 14_349_500], [21_000_500, 21_449_500]],
    LSB: [[3_604_000, 4_000_000], [7_129_000, 7_300_000], [14_154_000, 14_350_000], [21_204_000, 21_450_000]],
    USB: [[3_600_000, 3_996_000], [7_125_000, 7_296_000], [14_150_000, 14_346_000], [21_200_000, 21_446_000]],
    DATA: [[3_500_000, 3_597_000], [7_000_000, 7_122_000], [14_000_000, 14_147_000], [21_000_000, 21_197_000]],
    PKTLSB: [[3_503_000, 3_600_000], [7_003_000, 7_125_000], [14_003_000, 14_150_000], [21_003_000, 21_200_000]],
    RTTY: [[3_503_000, 3_597_000], [7_003_000, 7_122_000], [14_003_000, 14_147_000], [21_003_000, 21_197_000]],
    AM: [[3_605_000, 3_995_000], [7_130_000, 7_295_000], [14_155_000, 14_345_000], [21_205_000, 21_445_000]], FM: [],
  },
};
for (const l of ['advanced', 'extra'] as const) for (const m of Object.keys(VHF)) HF[l][m] = [...upper[l][m], ...others(m)];

for (const l of ['technician', 'general', 'advanced', 'extra'] as const) {
  test(l + ': every edge of every segment, to 1 Hz', () => {
    for (const mode of Object.keys(VHF)) for (const [lo, hi] of [...HF[l][mode], ...VHF[mode]]) {
      const says = (hz: number) => ok(hz / 1e6, mode, l);
      assert.deepEqual([lo - 1, lo, lo + 1, hi - 1, hi, hi + 1].map(says), [false, true, true, true, true, false], mode + ' ' + lo + '-' + hi);
    }
  });
  test(l + ': nothing between the segments', () => {
    // Every 500 Hz over HF. 60 m has its own test. Snapped data spots are checked by where they end up.
    for (const mode of Object.keys(VHF)) for (let hz = 1_000_000; hz <= 30_000_000; hz += 500) {
      if (hz > 5e6 && hz < 6e6) continue;
      const p = plan(hz / 1e6, mode, l);
      const at = p.ok ? p.hz : hz;
      assert.equal(p.ok, HF[l][mode].some(([lo, hi]) => at >= lo && at <= hi), mode + ' ' + hz);
    }
  });
}
test('refusals to expect', () => {
  for (const [mhz, mode] of [[14.2, 'SSB'], [7.15, 'SSB'], [3.75, 'SSB'], [21.25, 'SSB'], [14.01, 'CW'], [3.803, 'SSB'], [14.347, 'SSB'], [7.123, 'DATA'], [28.5, 'FM'], [14.3, 'FM'], [10.12, 'SSB'], [9.5, 'CW'], [219.5, 'DATA'], [0.475, 'CW']] as const) assert.equal(ok(mhz, mode), false, mhz + ' ' + mode);
  for (const l of ['general', 'extra'] as const) assert.deepEqual([ok(29.6, 'FM', l), ok(146.52, 'FM', l)], [true, true]);
  assert.deepEqual([ok(14.25, 'SSB', 'technician'), ok(28.6, 'SSB', 'technician'), ok(29.6, 'FM', 'technician'), ok(28.4, 'AM', 'technician'), ok(146.52, 'FM', 'technician'), ok(28.4, 'SSB', 'technician')], [false, false, false, false, true, true]);
});
test('60 m', () => {
  for (const l of ['general', 'advanced', 'extra'] as const) {
    for (const [mode, list] of [['USB', [5330.5, 5346.5, 5371.5, 5403.5]], ['SSB', [5330.5]], ['DATA', [5330.5, 5346.5, 5371.5, 5403.5]], ['CW', [5332, 5348, 5373, 5405]]] as const) for (const khz of list) {
      const p = plan(khz / 1e3, mode, l);
      assert.ok(p.ok && /100 W ERP/.test(p.note!) && p.hz === khz * 1e3, mode + ' ' + khz);
      for (const off of [-1, 1]) assert.equal(ok((khz * 1e3 + off) / 1e6, mode, l), false, mode + ' ' + khz + ' off by 1 Hz');
    }
    for (const mode of ['USB', 'DATA']) assert.deepEqual([5_351_499, 5_351_500, 5_363_500, 5_363_501].map((hz) => ok(hz / 1e6, mode, l)), [false, true, true, false], mode);
    assert.deepEqual([5_351_999, 5_352_000, 5_366_000, 5_366_001].map((hz) => ok(hz / 1e6, 'CW', l)), [false, true, true, false]);
  }
  for (const mode of ['AM', 'FM', 'LSB', 'RTTY', 'PKTLSB']) assert.equal(ok(5.36, mode), false, mode);
  const old = plan(5.3585, 'USB');
  assert.ok(old.ok && /9\.15 W ERP/.test(old.note!));
  assert.equal(ok(5.36, 'CW', 'technician'), false);
  assert.equal(ok(5.36), false, 'never a guess');
  assert.equal(ok(5.357), false, 'never a guess on the FT8 dial either');
  assert.equal(ok(5.3635, 'USB', 'general', { extraMarginHz: 1 }), false);
});
test('30 m and Technician HF name the 200 W limit', () => {
  for (const p of [plan(10.12, 'CW'), plan(7.03, 'CW', 'technician')]) assert.ok(p.ok && /200 W/.test(p.note!));
  const p = plan(7.03, 'CW');
  assert.ok(p.ok && p.note === undefined);
});
test('extra distance moves the limits, and can only add', () => {
  const at = (hz: number) => ok(hz / 1e6, 'SSB', 'general', { extraMarginHz: 1000 });
  assert.deepEqual([3_804_999, 3_805_000, 4_000_000].map(at), [false, true, true]);
  for (const extraMarginHz of [-1, NaN, Infinity]) assert.equal(ok(3.9, 'SSB', 'general', { extraMarginHz }), false);
  assert.throws(() => parseSection(section, { extraMarginHz: -1 }, 'strict'), /Extra distance/);
  assert.equal(parseSection(section, { licence: 'novice' }, 'lenient').values.licence, 'none');
});
test('choosing the mode', () => {
  const p = (mhz: number, mode?: string, info?: string, l: Licence = 'extra') => { const r = plan(mhz, mode, l, { info }); return r.ok ? [r.hz, r.rigMode, r.modeGuessed] : r.reason; };
  assert.deepEqual(p(14.0755), [14_074_000, 'PKTUSB', true]);
  assert.deepEqual(p(14.0755, 'ft8'), [14_074_000, 'PKTUSB', false]);
  // FT8 and FT4 dials are 2 kHz apart on 80 m, so the name of the mode decides.
  assert.deepEqual([p(3.5755, 'FT8'), p(3.5751, undefined, 'FT8 -10'), p(3.5755, 'FT4'), p(3.5755, 'DATA')], [[3_573_000, 'PKTUSB', false], [3_573_000, 'PKTUSB', true], [3_575_000, 'PKTUSB', false], [3_575_000, 'PKTUSB', false]]);
  assert.deepEqual([p(3.578, 'JS8'), p(10.1387, 'WSPR'), p(21.1425, 'PSK31')].map((x) => x[0]), [3_578_000, 10_138_700, 21_142_500], 'other modes stay where they are');
  assert.deepEqual(p(7.0505, 'FT4'), [7_047_500, 'PKTUSB', false]);
  assert.deepEqual(p(14.0755, 'CW'), [14_075_500, 'CW', false]);
  assert.deepEqual(p(14.25, undefined, 'CW 599'), [14_250_000, 'CW', true]);
  assert.deepEqual(p(14.25, undefined, 'CWOPS member'), [14_250_000, 'USB', true]);
  assert.deepEqual(p(14.25, undefined, 'I AM here until 10 AM, am back later'), [14_250_000, 'USB', true]);
  assert.deepEqual(p(14.25, 'what?', 'big AM net'), [14_250_000, 'AM', true]);
  assert.deepEqual(p(14.03, ''), [14_030_000, 'CW', true]);
  assert.deepEqual(p(7.2, 'PH'), [7_200_000, 'LSB', false]);
  assert.deepEqual(p(10.11), [10_110_000, 'CW', true]);
  assert.deepEqual(p(10.137), [10_136_000, 'PKTUSB', true]);
  const unknown = 'The mode of this spot is unknown.';
  for (const mhz of [10.132, 10.145, 50.125, 50.313, 146.52, 144.174]) assert.equal(p(mhz), unknown);
  assert.deepEqual(p(144.1745, 'FT8'), [144_174_000, 'PKTUSB', false]);
  assert.match(String(p(14.16, undefined, undefined, 'general')), /General class/);
});
test('unusable input is refused and never throws', () => {
  for (const mhz of [NaN, Infinity, -14.2, 0, 1e30, '14.2', null, undefined, {}]) assert.equal(ok(mhz as number, 'CW'), false, String(mhz));
  for (const l of ['none', '', 'constructor', '__proto__', undefined, null]) assert.deepEqual(planTune({ mhz: 14.03, mode: 'CW', licence: l as Licence, extraMarginHz: 0 }), { ok: false, reason: CHOOSE_CLASS }, String(l));
  for (const mode of [null, 7, {}, [], 'CW\nT 1', 'x'.repeat(1e5)]) { const p = plan(14.25, mode as string); assert.ok(p.ok && p.rigMode === 'USB', String(mode).slice(0, 20)); }
  assert.ok(plan(14.25, undefined, 'general', { info: '('.repeat(1e5) }).ok);
});
test('only four kinds of command may go to the radio', () => {
  for (const c of ['f', 'm', 'F 14074000', 'M CW 0', 'M PKTUSB 0']) assert.ok(mayRigSend(c), c);
  for (const c of ['T 1', 'T', 't', '\\set_ptt 1', 'F 14074000\nT 1', 'f\n', 'F -1', 'F NaN', 'F 1.5', 'F 1e7', 'F 0', 'M CW 500', 'M XX 0', 'M CW 0\nT 1', 'M CW 0 T 1', 'S 1 VFOB', 'fm', '']) assert.equal(mayRigSend(c), false, JSON.stringify(c));
});
test('off by default', async () => {
  assert.equal(JSON.parse(await readFile('config/station.example.json', 'utf8')).integrations.rigctld.allowTune, false);
  assert.equal(parseSection(section, undefined, 'strict').values.licence, 'none');
  const s = await startServer();
  try {
    assert.equal((await s.get('config')).station.integrations.rigctld.allowTune, false);
    const r = await s.send('rig/tune', 'POST', { mhz: 14.25, mode: 'SSB' });
    assert.deepEqual([r.status, r.json.error], [409, 'Tuning from the map is turned off under Setup']);
  } finally { await s.stop(); }
});

test('the button hides, says why not, and marks a guess', async () => {
  Object.assign(globalThis, { window: globalThis, innerWidth: 1200, document: { hidden: false }, localStorage: { getItem: () => null, setItem() {} } });
  const vite = await createServer({ server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
  try {
    const { tuneCheck } = await vite.ssrLoadModule('/src/features/privileges/TuneButton.tsx') as typeof import('../src/features/privileges/TuneButton.tsx');
    const store = await vite.ssrLoadModule('/src/store.ts') as typeof import('../src/store.ts');
    const set = (allowTune: boolean, state: string, licence?: string) => store.setState({ station: { integrations: { rigctld: { allowTune } } } as any, equipment: { rig: { state } }, settings: licence ? { privileges: { licence, extraMarginHz: 0 } } : {} });
    assert.equal(tuneCheck({ mhz: 14.03 }).show, false);
    set(false, 'connected', 'general');
    assert.equal(tuneCheck({ mhz: 14.03 }).show, false);
    set(true, 'error', 'general');
    assert.equal(tuneCheck({ mhz: 14.03 }).show, false);
    set(true, 'connected');
    assert.deepEqual(tuneCheck({ mhz: 14.03 }), { show: true, ok: false, label: 'Tune', reason: CHOOSE_CLASS });
    set(true, 'connected', 'general');
    assert.deepEqual(tuneCheck({ mhz: 14.03 }), { show: true, ok: true, label: 'Tune (CW, guessed)' });
    assert.deepEqual(tuneCheck({ mhz: 14.03, mode: 'CW' }), { show: true, ok: true, label: 'Tune' });
    assert.equal(tuneCheck({ mhz: 14.2, mode: 'SSB' }).ok, false);
  } finally { await vite.close(); }
});

/** A radio that keeps every line it gets. answer can hold back or change the reply to F and M; null sends nothing. */
async function radio() {
  const r = { all: [] as string[], answer: async (_line: string): Promise<string | null> => 'RPRT 0\n', drop: () => { for (const c of open) c.destroy(); } };
  const open = new Set<net.Socket>();
  const server = net.createServer((c) => {
    open.add(c);
    c.on('error', () => {});
    c.on('close', () => open.delete(c));
    let turn = Promise.resolve();
    c.on('data', (d) => { for (const line of d.toString().split('\n').slice(0, -1)) {
      r.all.push(line);
      turn = turn.then(async () => { const a = line === 'f' ? '14074000\n' : line === 'm' ? 'USB\n2400\n' : await r.answer(line); if (a && !c.destroyed) c.write(a); });
    } });
  });
  return Object.assign(r, { port: await listen(server), sets: () => r.all.filter((l) => l !== 'f' && l !== 'm'), close: () => { r.drop(); server.close(); } });
}
const links = (port: number, more = {}) => ({ rigctld: { enabled: true, host: '127.0.0.1', port, allowTune: true }, ...more });

test('a 0.1.0 settings file loads, and tuning waits for a class', async () => {
  const rig = await radio();
  const s = await startServer({ config: JSON.stringify({ ...STATION, integrations: links(rig.port) }) });
  const tune = (body: unknown) => s.send('rig/tune', 'POST', body);
  try {
    await until('rig', async () => (await s.get('equipment')).rig.state === 'connected');
    const cfg = await s.get('config');
    assert.deepEqual([cfg.station.integrations.rigctld.allowTune, cfg.station.settings.privileges.licence, cfg.warnings], [true, 'none', []]);
    const r = await tune({ mhz: 14.25, mode: 'SSB' });
    assert.deepEqual([r.status, r.json.error, rig.sets()], [409, CHOOSE_CLASS, []]);
    assert.equal((await s.send('settings/privileges', 'PUT', { extraMarginHz: -5 })).status, 400);
    assert.equal((await s.send('settings/privileges', 'PUT', { licence: 'general' })).status, 200);

    const good = await tune({ mhz: 14.0755, mode: 'FT8' });
    assert.equal(good.status, 200);
    assert.match(good.json.note, /usual dial/);
    assert.deepEqual(rig.sets(), ['F 14074000', 'M PKTUSB 0']);

    for (const body of [{}, null, [], { mhz: 'x' }, { mhz: -14.25 }, { mhz: null, mode: 'CW' }, { mhz: 14.2, mode: 'SSB' }, { mhz: 146.52 }, { mhz: 14.2, mode: { a: 1 } }]) assert.ok((await tune(body)).status >= 400, JSON.stringify(body));
    assert.equal(rig.sets().length, 2);
    assert.ok(rig.all.every((l) => /^(f|m|F \d+|M [A-Z]+ 0)$/.test(l)), rig.all.join());
  } finally { await s.stop(); rig.close(); }
});
test('refused commands, a second tune, a lost link and WSJT-X on the air', async () => {
  const [rig, udp] = [await radio(), await freeUdp()];
  const s = await startServer({ integrations: links(rig.port, { wsjtx: { enabled: true, port: udp } }), settings: { privileges: { licence: 'general' } } });
  const tune = () => s.send('rig/tune', 'POST', { mhz: 14.25, mode: 'SSB' });
  const ready = (what: string, f: (e: any) => unknown) => until(what, async () => f(await s.get('equipment')));
  const status = (tx: number) => sendUdp(udp, wsjtxPacket(1, Buffer.from([0, 0, 0, 0, 0, 0xd6, 0xc0, 0x90]), wsjtxText('FT8'), wsjtxText(''), wsjtxText(''), wsjtxText('FT8'), Buffer.from([1, tx, 0]), u32(0)));
  try {
    await ready('rig', (e) => e.rig.state === 'connected' && e.wsjtx.state === 'listening');
    rig.answer = async (l) => (l.startsWith('M') ? 'RPRT -9\n' : 'RPRT 0\n');
    assert.match((await tune()).json.error, /frequency was set but the radio kept its old mode/);
    assert.deepEqual(rig.sets(), ['F 14250000', 'M USB 0']);

    rig.all.length = 0;
    rig.answer = async () => 'RPRT -1\n';
    assert.equal((await tune()).status, 409);
    assert.deepEqual(rig.sets(), ['F 14250000'], 'no mode after a refused frequency');

    rig.all.length = 0;
    let release = () => {};
    const held = new Promise<void>((r) => { release = r; });
    rig.answer = async () => { await held; return 'RPRT 0\n'; };
    const first = tune();
    await until('first tune', () => rig.sets().length === 1);
    const second = await tune();
    assert.deepEqual([second.status, rig.sets().length], [409, 1]);
    assert.match(second.json.error, /still being tuned/);
    release();
    assert.equal((await first).status, 200);

    await status(1);
    await ready('transmitting', (e) => e.wsjtx.transmitting === true);
    rig.all.length = 0;
    assert.match((await tune()).json.error, /WSJT-X is transmitting/);
    assert.deepEqual(rig.sets(), []);
    await status(0);
    await ready('receiving', (e) => e.wsjtx.transmitting === false);
    assert.equal((await tune()).status, 200);

    rig.answer = async () => { rig.drop(); return null; };
    assert.equal((await tune()).status, 409, 'link lost while tuning');
    await sleep(50);
    assert.match((await tune()).json.error, /not connected/);
    rig.answer = async () => 'RPRT 0\n';
    await ready('rig again', (e) => e.rig.state === 'connected');
    assert.equal((await tune()).status, 200, 'a lost link does not block later tuning');
  } finally { await s.stop(); rig.close(); }
});
