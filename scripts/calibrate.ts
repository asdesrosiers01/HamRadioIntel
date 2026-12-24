// Scores the HF model against the last 24 hours of WSPR around your station, and searches a few physical
// constants for better values. Even hours are used for tuning; odd hours are held back to test the result.
// Past ionosonde data is not available here, so this exercises the climatology on its own.
import { HF_BANDS, MODES } from '../shared/bands.ts';
import { distanceKm, fromGrid, toGrid } from '../shared/geo.ts';
import { TUNING, predictPath, type Ionosphere } from '../shared/propagation.ts';
import { loadConfig, station } from '../server/config.ts';
import { json } from '../server/cache.ts';
import { ionosphere, solar } from '../server/feeds/space.ts';
import { REFERENCE } from '../server/propagation.ts';

await loadConfig();
const [now, sun] = await Promise.all([ionosphere(), solar()]);
const g = fromGrid(toGrid(station().lat, station().lon, 4))!;
const start = Math.floor(Date.now() / 3600000) * 3600000;
const ask = async (sql: string) => (await json('https://db1.wspr.live/?query=' + encodeURIComponent(sql + ' FORMAT JSONCompact'), { feed: 'wspr', ttl: 86400 })).data as any[][];
const id = (code: number) => HF_BANDS.find((b) => b.wspr === code)?.id;

type Trial = { hour: number; band: string; mhz: number; tx: any; rx: any; w: number; snr: number | null; iono: Ionosphere };
const trials: Trial[] = [];
for (let h = 2; h <= 24; h += 2) {
  // Alternate odd and even clock slots so both sets span day and night.
  const from = (start - h * 3600000) / 1000;
  const span = `time >= toDateTime(${from}) AND time < toDateTime(${from + 1800})`;
  const near = `tx_lat BETWEEN ${g.lat - 1.5} AND ${g.lat + 1.5} AND tx_lon BETWEEN ${g.lon - 2} AND ${g.lon + 2}`;
  const heard = await ask(`SELECT band, tx_sign, any(tx_lat), any(tx_lon), rx_sign, max(power), quantileExact(0.5)(snr) FROM wspr.rx WHERE ${span} AND ${near} GROUP BY band, tx_sign, rx_sign LIMIT 20000`);
  const rx = await ask(`SELECT band, rx_sign, any(rx_lat), any(rx_lon) FROM wspr.rx WHERE ${span} GROUP BY band, rx_sign HAVING count() >= 3 LIMIT 20000`);
  await new Promise((r) => setTimeout(r, 7000));
  const t = from * 1000 + 900000;
  const kp = [...sun.kpHistory].reverse().find((k) => k.t <= t)?.kp ?? now.kp;
  const iono: Ionosphere = { time: t, ssn: now.ssn, kp, soundings: [], drap: null };
  const spots = new Map(heard.map((r) => [r[0] + r[1] + '>' + r[4], r[6]]));
  const txs = new Map(heard.map((r) => [r[0] + r[1], r]));
  for (const b of HF_BANDS) for (const x of [...txs.values()].filter((r) => id(r[0]) === b.id).slice(0, 6)) {
    for (const r of rx) {
      if (r[0] !== x[0]) continue;
      const tx = { lat: x[2], lon: x[3] };
      const far = { lat: r[2], lon: r[3] };
      const snr = spots.get(x[0] + x[1] + '>' + r[1]) ?? null;
      // Keep every success and a fixed third of the silent paths.
      if (distanceKm(tx, far) > 300 && (snr !== null || (r[1].charCodeAt(1) + r[1].length) % 3 === 0)) trials.push({ hour: h, band: b.id, mhz: b.mhz, tx, rx: far, w: 10 ** ((x[5] - 30) / 10), snr, iono });
    }
  }
}
function score(set: Trial[]) {
  const by: Record<string, { hit: number; miss: number; fa: number; quiet: number; err: number }> = {};
  const caches = new Map<number, Map<string, any>>();
  for (const t of set) {
    const cache = caches.get(t.hour) ?? new Map();
    caches.set(t.hour, cache);
    const p = predictPath({ tx: t.tx, rx: t.rx, mhz: t.mhz, powerW: t.w, iono: t.iono, txAnt: REFERENCE, rxAnt: REFERENCE, noise: 'residential', cache }).snr;
    const s = (by[t.band] ??= { hit: 0, miss: 0, fa: 0, quiet: 0, err: 0 });
    const w = t.snr === null ? 3 : 1;
    if (p >= MODES.WSPR) { t.snr === null ? (s.fa += w) : (s.hit++, (s.err += p - t.snr)); } else t.snr === null ? (s.quiet += w) : s.miss++;
  }
  const rows = Object.entries(by).map(([band, s]) => {
    const n = s.hit + s.miss + s.fa + s.quiet;
    const c = ((s.hit + s.miss) * (s.hit + s.fa) + (s.quiet + s.miss) * (s.quiet + s.fa)) / n;
    return { band, heard: s.hit + s.miss, caught: s.hit / Math.max(1, s.hit + s.miss), skill: n > c ? (s.hit + s.quiet - c) / (n - c) : 0, bias: s.hit ? s.err / s.hit : 0 };
  }).filter((r) => r.heard >= 30);
  return { rows, mean: rows.reduce((a, r) => a + r.skill, 0) / Math.max(1, rows.length) };
}
const show = (name: string, s: ReturnType<typeof score>) => {
  console.log(name + ': mean skill ' + s.mean.toFixed(3));
  for (const r of s.rows) console.log('  ' + r.band.padEnd(5), 'heard ' + String(r.heard).padStart(5), ' caught ' + (100 * r.caught).toFixed(0).padStart(3) + '%', ' skill ' + r.skill.toFixed(2), ' SNR bias ' + r.bias.toFixed(1));
};
const train = trials.filter((t) => t.hour % 4 === 0);
const test = trials.filter((t) => t.hour % 4 !== 0);
console.log(trials.length + ' paths; ' + train.length + ' to tune, ' + test.length + ' held back');
show('Before, held-back hours', score(test));
let best = score(train).mean;
const steps: Record<keyof typeof TUNING, number[]> = { auroraDb: [0, 1.5, 3, 5, 10], excessDb: [0, 3, 6, 9], nightF2: [2.2, 2.6, 3, 3.5, 4], noonF2: [5.4, 5.9, 6.4, 7, 7.6], hopLossDb: [1, 2.5, 4] };
for (let pass = 0; pass < 2; pass++) for (const k of Object.keys(steps) as (keyof typeof TUNING)[]) for (const v of steps[k]) {
  const old = TUNING[k];
  TUNING[k] = v;
  const m = score(train).mean;
  if (m > best + 0.001) best = m; else TUNING[k] = old;
}
console.log('Tuned', TUNING);
show('After, tuning hours', score(train));
show('After, held-back hours', score(test));
