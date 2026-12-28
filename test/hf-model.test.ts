import assert from 'node:assert/strict';
import test from 'node:test';
import { ionoAt, modelFoEs, modelFoF2, predictPath, stormIndex, type Ionosphere } from '../shared/propagation.ts';
import { sixMetrePath } from '../shared/six-metres.ts';

const mid = { lat: 45, lon: -75 };
const june = Date.UTC(2026, 5, 21, 16);
const december = Date.UTC(2026, 11, 21, 16);
const iono = (o: Partial<Ionosphere> = {}): Ionosphere => ({ time: december, ssn: 80, kp: 1, soundings: [], drap: null, ...o });

test('storms: recent Kp counts, older Kp fades, and the F2 layer thins', () => {
  assert.equal(stormIndex({ kp: 1 }), 0);
  assert.ok(stormIndex({ kp: 7 }) > 0.5);
  assert.ok(stormIndex({ kp: 1, kpHistory: [1, 1, 1, 7] }) > stormIndex({ kp: 1, kpHistory: [7, 1, 1, 1] }), 'a fresh storm counts for more');
  assert.equal(stormIndex({ kp: 7, kpHistory: [] }), stormIndex({ kp: 7 }), 'no history: the present Kp is used');
  assert.ok(modelFoF2(mid, june, 80, 0.6) < modelFoF2(mid, june, 80) * 0.85);
  assert.ok(modelFoF2({ lat: 0, lon: -75 }, june, 80, 0.6) > modelFoF2({ lat: 0, lon: -75 }, june, 80) * 0.9, 'little change near the equator');
});
test('sporadic E is a summer event in both hemispheres', () => {
  assert.ok(modelFoEs(mid, june) > modelFoEs(mid, december) + 2);
  const south = { lat: -35, lon: -75 };
  assert.ok(modelFoEs(south, december) > modelFoEs(south, june) + 2);
});
test('an ionosonde overhead sets both foF2 and M(3000)', () => {
  const s = { ...mid, name: 'x', time: december, fof2: 9, md: 3.4, mufd: 30.6, confidence: 20 };
  const v = ionoAt(mid, iono({ soundings: [s] }));
  assert.ok(Math.abs(v.fof2 - 9) < 0.3 && Math.abs(v.m3000 - 3.4) < 0.03, JSON.stringify(v));
});
test('6 m keeps its own model, also when bands share one cache', () => {
  const cache = new Map();
  const o = { tx: mid, rx: { lat: 35, lon: -90 }, powerW: 100, iono: iono() };
  const alone = sixMetrePath({ ...o, mhz: 50.3 }).snr;
  const hf = predictPath({ ...o, mhz: 28.2 }).snr;
  assert.equal(predictPath({ ...o, mhz: 28.2, cache }).snr, hf);
  assert.equal(predictPath({ ...o, mhz: 50.3, cache }).snr, alone);
  assert.equal(predictPath({ ...o, mhz: 28.2, cache }).snr, hf);
});
