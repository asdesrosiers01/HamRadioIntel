// HF from a portable station: how likely stations near, at middle distance and far away are to copy it, hour by hour.
import { NOISE, REFERENCE } from '../../propagation.ts';
import { HF_BANDS, MODES } from '../../../shared/bands.ts';
import { destination, type LatLon } from '../../../shared/geo.ts';
import { coverageGrid, predictPath, reliability, type Ionosphere } from '../../../shared/propagation.ts';
import type { PlanHour, PlanMode } from '../../../shared/activation.ts';
import type { Antenna, Grid } from '../../../shared/types.ts';

const HOUR = 3600000;
/** Assumptions about typical portable antennas. None was measured. */
export const PORTABLE: Record<string, Antenna> = {
  wire: { id: 'wire', name: 'Sloping end-fed wire', type: 'wire', use: 'hf', heightM: 8, endHeightM: 2, gainDbi: 1, lossDb: 2 },
  dipole: { id: 'dipole', name: 'Dipole at 8 m', type: 'wire', use: 'hf', heightM: 8, gainDbi: 2, lossDb: 1 },
  vertical: { id: 'vertical', name: 'Loaded whip with radials', type: 'vertical', use: 'hf', heightM: 0, gainDbi: 0, lossDb: 3 },
};
/** The figures are for one station picked at random, and an activation has many listeners, so low ones still count. A choice, not a standard. */
const FLOOR = 3;
const RINGS = [[150, 300], [600, 1000], [1500, 2500]];
type Gear = { tx: LatLon; watts: number; antenna: string; iono: Ionosphere };

/** The ionosphere to use at a later hour: a flare is over in about an hour, and today's storm says nothing about next week. */
export function ionoFor(iono: Ionosphere, time: number): Ionosphere {
  const ahead = Math.abs(time - iono.time);
  return { ...iono, drap: ahead > HOUR ? null : iono.drap, ...(ahead > 24 * HOUR ? { kp: 2, kpHistory: [] } : {}) };
}
export function planHours(o: Gear & { start: number; hours: number; mode: PlanMode }): PlanHour[] {
  const rings = RINGS.map((ring) => ring.flatMap((km) => Array.from({ length: 8 }, (_, i) => destination(o.tx, i * 45, km))));
  const bands = HF_BANDS.filter((b) => b.id !== '160m' && b.id !== '6m' && !(o.mode === 'SSB' && b.id === '30m'));
  return Array.from({ length: o.hours }, (_, h) => {
    const t = o.start + h * HOUR;
    const iono = ionoFor(o.iono, t);
    // It is keyed by place alone, so each hour needs its own.
    const cache = new Map();
    const rows = bands.map((b) => {
      const [near, mid, far] = rings.map((ring) => Math.round((100 * ring.reduce((s, rx) => s + reliability(predictPath({ tx: o.tx, rx, mhz: b.mhz, powerW: o.watts, iono, time: t, txAnt: PORTABLE[o.antenna], rxAnt: REFERENCE, noise: NOISE, cache }).snr, MODES[o.mode], b.mhz), 0)) / ring.length));
      return { id: b.id, near, mid, far, score: Math.round((10 * (near + mid + far)) / 3) / 10 };
    });
    // The channels and power limits of 60 m differ by country, so it is shown but never recommended.
    const top = rows.filter((b) => b.id !== '60m').reduce((a, b) => (b.score > a.score ? b : a));
    return { t, best: Math.max(top.near, top.mid, top.far) >= FLOOR ? top.id : null, climatology: t - o.iono.time > 8 * HOUR, bands: rows };
  });
}
export const parkGrid = (o: Gear & { mhz: number; time: number }): Grid =>
  coverageGrid({ tx: o.tx, mhz: o.mhz, powerW: o.watts, iono: ionoFor(o.iono, o.time), time: o.time, txAnt: PORTABLE[o.antenna], rxAnt: REFERENCE, noise: NOISE });
