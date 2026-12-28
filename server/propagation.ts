import { memo } from './cache.ts';
import { station } from './config.ts';
import { ionosphere } from './feeds/space.ts';
import { wsprTruth } from './feeds/spots.ts';
import { HF_BANDS, MODES, type Mode } from '../shared/bands.ts';
import { distanceKm, type LatLon } from '../shared/geo.ts';
import { REGIONS, coverageGrid, ionoAt, predictPath, reliability } from '../shared/propagation.ts';
import type { Antenna } from '../shared/types.ts';

/** The far end is assumed to be a typical home station: a lossy wire at 10 m and suburban noise. */
export const REFERENCE: Antenna = { id: 'ref', name: 'Typical home wire', type: 'wire', use: 'hf', heightM: 10, gainDbi: 2, lossDb: 5 };
export const NOISE = 'residential' as const;
export const hf = () => {
  const s = station();
  return { s, ant: s.antennas.find((a) => a.use === 'hf') ?? REFERENCE, watts: s.radios.find((r) => /160m|80m|40m|20m|10m|hf/i.test(r.bands))?.powerW ?? 100 };
};

export const grid = (band: string) => memo('grid' + band, 300, async () => {
  const b = HF_BANDS.find((x) => x.id === band);
  if (!b) throw new Error('Unknown band');
  const { s, ant, watts } = hf();
  return { band, grid: coverageGrid({ tx: s, mhz: b.mhz, powerW: watts, iono: await ionosphere(), txAnt: ant, rxAnt: REFERENCE, noise: NOISE }) };
});

const FRESH = 3 * 3600000;
export const basisOk = (b: { solarAt: number | null; soundings: number }) => b.soundings >= 3 || (b.solarAt !== null && Date.now() - b.solarAt < FRESH);
let paths = { time: 0, cache: new Map<string, any>() };
/**
 * Chance (0 to 100) that one station picked at random at target can read you now, from the model alone. An unknown mode is
 * judged as SSB. basisOk is false when the model has neither recent solar data nor three live ionosondes,
 * and the chance is then a guess.
 */
export async function pathNow(target: LatLon, mhz: number, mode?: string): Promise<{ chance: number; basisOk: boolean }> {
  const iono = await ionosphere();
  if (paths.time !== iono.time) paths = { time: iono.time, cache: new Map() };
  const { s, ant, watts } = hf();
  const { snr } = predictPath({ tx: s, rx: target, mhz, powerW: watts, iono, txAnt: ant, rxAnt: REFERENCE, noise: NOISE, cache: paths.cache });
  const m = (mode ?? '').toUpperCase();
  const need = m === 'CW' ? MODES.CW : m === 'WSPR' ? MODES.WSPR : /^(FT\d|JT|JS8|Q65|FST4|MSK|PSK|MFSK)/.test(m) ? MODES.FT8 : MODES.SSB;
  return { chance: Math.round(100 * reliability(snr, need, mhz)), basisOk: basisOk(iono.basis) };
}

/** Best reliability per band and region, per mode, for now or for each of the next 24 hours. */
export const outlook = () => memo('outlook', 300, async () => {
  const iono = await ionosphere();
  const { s, ant, watts } = hf();
  const at = (time: number, caches: Map<string, any>) => HF_BANDS.map((b) => REGIONS.map((r) =>
    Math.max(...r.points.map((rx) => (distanceKm(s, rx) < 150 ? -200 : predictPath({ tx: s, rx, mhz: b.mhz, powerW: watts, iono, time, txAnt: ant, rxAnt: REFERENCE, noise: NOISE, cache: caches }).snr)))));
  const pct = (snr: number[][], m: Mode) => snr.map((row, i) => row.map((x) => Math.round(100 * reliability(x, MODES[m], HF_BANDS[i].mhz))));
  const now = at(iono.time, new Map());
  const start = Math.floor(iono.time / 3600000) * 3600000;
  const here = ionoAt(s, iono);
  return {
    time: iono.time, bands: HF_BANDS.map((b) => b.id), regions: REGIONS.map(({ id, name }) => ({ id, name })), soundings: iono.soundings.length, basisOk: basisOk(iono.basis),
    now: { SSB: pct(now, 'SSB'), CW: pct(now, 'CW'), FT8: pct(now, 'FT8') },
    hours: Array.from({ length: 24 }, (_, h) => ({ t: start + h * 3600000, ft8: pct(at(start + h * 3600000, new Map()), 'FT8') })),
    here: { fof2: here.fof2, muf: here.fof2 * here.m3000 },
    antenna: ant.name, watts,
  };
});

/**
 * Score the model against the last hour of WSPR. For each local transmitter, every receiver active on
 * that band is a trial: did it decode, and did the model say it would? Receivers' antennas and local
 * noise are unknown, so even a perfect ionosphere would not score 100%.
 */
export const validate = () => memo('validate', 900, async () => {
  const [truth, iono] = await Promise.all([wsprTruth(), ionosphere()]);
  const mid = iono.time - 1800000;
  const txs = new Map<string, (typeof truth.heard)[number]>();
  const spots = new Map<string, number>();
  for (const h of truth.heard) { txs.set(h.band + h.tx, h); spots.set(h.band + h.tx + '>' + h.rx, h.snr); }
  const rows = HF_BANDS.map((b) => {
    let hit = 0, miss = 0, falseAlarm = 0, quiet = 0, sum = 0, sq = 0, n = 0;
    const cache = new Map();
    const active = truth.receivers.filter((r) => r.band === b.id);
    const local = [...txs.values()].filter((t) => t.band === b.id).slice(0, 25);
    for (const t of local) for (const r of active) {
      const tx = { lat: t.txLat, lon: t.txLon };
      const km = distanceKm(tx, r);
      if (km < 300) continue;
      const p = predictPath({ tx, rx: r, mhz: b.mhz, powerW: 10 ** ((t.dbm - 30) / 10), iono, time: mid, txAnt: REFERENCE, rxAnt: REFERENCE, noise: NOISE, cache });
      const got = spots.get(b.id + t.tx + '>' + r.rx);
      const said = p.snr >= MODES.WSPR;
      if (got !== undefined) { said ? hit++ : miss++; if (said) { const e = p.snr - got; sum += e; sq += e * e; n++; } } else said ? falseAlarm++ : quiet++;
    }
    const total = hit + miss + falseAlarm + quiet;
    const chance = total ? ((hit + miss) * (hit + falseAlarm) + (quiet + miss) * (quiet + falseAlarm)) / total : 0;
    return { band: b.id, transmitters: local.length, paths: total, hit, miss, falseAlarm, quiet,
      skill: total > chance ? (hit + quiet - chance) / (total - chance) : null, bias: n ? sum / n : null, rmse: n ? Math.sqrt(sq / n) : null };
  }).filter((r) => r.paths > 0);
  return { time: Date.now(), rows };
});
