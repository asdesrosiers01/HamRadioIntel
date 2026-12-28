// Can this station reach a repeater? Terrain loss after ITU-R P.526-16 (delta-Bullington), surroundings after P.2108-2,
// man-made noise after P.372-18, then a power budget each way. Distances in km, heights in m, frequencies in MHz.
import { EARTH_KM } from './geo.ts';

export type Surroundings = 'open' | 'suburban' | 'trees' | 'city';
export type Word = 'should' | 'may' | 'unlikely' | 'none';
export type Profile = { km: number[]; m: number[] };

const AE = (EARTH_KM * 4) / 3;
const CE = 1 / AE;
const PERMITTIVITY = 22;
const CONDUCTIVITY = 0.003;
const wavelength = (mhz: number) => 299.792458 / mhz;

/** Loss over one knife edge, dB. */
export const edgeLoss = (v: number) => (v > -0.78 ? 6.9 + 20 * Math.log10(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1) : 0);

/** Loss of the single edge that stands for the whole profile. ht and hr are heights above sea level. */
function bullington(p: Profile, ht: number, hr: number, mhz: number): number {
  const d = p.km[p.km.length - 1];
  const l = wavelength(mhz);
  const line = (x: number) => (ht * (d - x) + hr * x) / d;
  let up = -Infinity, back = -Infinity, vMax = -Infinity;
  for (let i = 1; i < p.km.length - 1; i++) {
    const x = p.km[i];
    const h = p.m[i] + 500 * CE * x * (d - x);
    up = Math.max(up, (h - ht) / x);
    back = Math.max(back, (h - hr) / (d - x));
    vMax = Math.max(vMax, (h - line(x)) * Math.sqrt((0.002 * d) / (l * x * (d - x))));
  }
  let v = vMax;
  if (up >= (hr - ht) / d) {
    const x = (hr - ht + back * d) / (up + back);
    v = (ht + up * x - line(x)) * Math.sqrt((0.002 * d) / (l * x * (d - x)));
  }
  const e = edgeLoss(v);
  return e + (1 - Math.exp(-e / 6)) * (10 + 0.02 * d);
}

/** First term of the diffraction series over a smooth earth of radius a. */
function firstTerm(d: number, h1: number, h2: number, mhz: number, a: number): number {
  const s = (18000 * CONDUCTIVITY) / mhz;
  const k = 0.36 * (a * mhz) ** (-1 / 3) * ((PERMITTIVITY - 1) ** 2 + s * s) ** -0.25 * Math.sqrt(PERMITTIVITY ** 2 + s * s);
  const beta = (1 + 1.6 * k ** 2 + 0.67 * k ** 4) / (1 + 4.5 * k ** 2 + 1.53 * k ** 4);
  const x = 2.188 * beta * mhz ** (1 / 3) * a ** (-2 / 3) * d;
  const f = x >= 1.6 ? 11 + 10 * Math.log10(x) - 17.6 * x : -20 * Math.log10(x) - 5.6488 * x ** 1.425;
  const g = (h: number) => {
    const b = beta * 9.575e-3 * beta * mhz ** (2 / 3) * a ** (-1 / 3) * h;
    return Math.max(2 + 20 * Math.log10(k), b > 2 ? 17.6 * Math.sqrt(b - 1.1) - 5 * Math.log10(b - 1.1) - 8 : 20 * Math.log10(b + 0.1 * b ** 3));
  };
  return -f - g(h1) - g(h2);
}
function smoothEarth(d: number, h1: number, h2: number, mhz: number): number {
  if (d >= Math.sqrt(2 * AE) * (Math.sqrt(0.001 * h1) + Math.sqrt(0.001 * h2))) return Math.max(0, firstTerm(d, h1, h2, mhz, AE));
  const c = (h1 - h2) / (h1 + h2);
  const m = (250 * d * d) / (AE * (h1 + h2));
  const b = 2 * Math.sqrt((m + 1) / (3 * m)) * Math.cos(Math.PI / 3 + Math.acos(((3 * c) / 2) * Math.sqrt((3 * m) / (m + 1) ** 3)) / 3);
  const d1 = (d / 2) * (1 + b);
  const d2 = d - d1;
  const h = ((h1 - (500 * d1 * d1) / AE) * d2 + (h2 - (500 * d2 * d2) / AE) * d1) / d;
  const need = 17.456 * Math.sqrt((d1 * d2 * wavelength(mhz)) / d);
  if (h > need) return 0;
  const a = firstTerm(d, h1, h2, mhz, 500 * (d / (Math.sqrt(h1) + Math.sqrt(h2))) ** 2);
  return a < 0 ? 0 : (1 - h / need) * a;
}

/** Loss beyond free space, dB, with its parts. hA and hB are antenna heights above ground. */
export function terrainLoss(p: Profile, hA: number, hB: number, mhz: number): { total: number; real: number; smooth: number; sphere: number } {
  const n = p.km.length - 1;
  const d = p.km[n];
  const ht = p.m[0] + hA;
  const hr = p.m[n] + hB;
  const real = bullington(p, ht, hr, mhz);
  let v1 = 0, v2 = 0, top = -Infinity, near = -Infinity, far = -Infinity;
  for (let i = 1; i <= n; i++) {
    const [x, y, h, g] = [p.km[i], p.km[i - 1], p.m[i], p.m[i - 1]];
    v1 += (x - y) * (h + g);
    v2 += (x - y) * (h * (2 * x + y) + g * (x + 2 * y));
    if (i === n) break;
    const over = h - (ht * (d - x) + hr * x) / d;
    top = Math.max(top, over);
    near = Math.max(near, over / x);
    far = Math.max(far, over / (d - x));
  }
  let sa = (2 * v1 * d - v2) / (d * d);
  let sb = (v2 - v1 * d) / (d * d);
  if (top > 0) { sa -= (top * near) / (near + far); sb -= (top * far) / (near + far); }
  const [ea, eb] = [ht - Math.min(sa, p.m[0]), hr - Math.min(sb, p.m[n])];
  const smooth = bullington({ km: p.km, m: p.km.map(() => 0) }, ea, eb, mhz);
  const sphere = smoothEarth(d, ea, eb, mhz);
  return { total: real + Math.max(sphere - smooth, 0), real, smooth, sphere };
}
export const freeSpace = (mhz: number, km: number) => 32.45 + 20 * Math.log10(mhz) + 20 * Math.log10(km);

/** Height of what stands around the station, m. */
const AROUND: Record<Surroundings, number> = { open: 10, suburban: 10, trees: 15, city: 20 };
/** The antenna height to use on the path, and the loss from what stands around it. */
export function surroundingsLoss(heightM: number, kind: Surroundings, mhz: number): { height: number; loss: number } {
  const h = Math.max(1, heightM);
  const r = AROUND[kind];
  if (h >= r) return { height: h, loss: 0 };
  const ghz = mhz / 1000;
  if (kind === 'open') return { height: r, loss: -(21.8 + 6.2 * Math.log10(ghz)) * Math.log10(h / r) };
  const v = 0.342 * Math.sqrt(ghz) * Math.sqrt((r - h) * ((Math.atan((r - h) / 27) * 180) / Math.PI));
  return { height: r, loss: edgeLoss(v) - 6.03 };
}

const NOISE = { city: 76.8, residential: 72.5, rural: 67.2 } as const;
/** Weakest usable FM signal, dBm. The noise formula ends at 250 MHz, so above that only receiver noise counts. */
export function weakestFm(mhz: number, noise: keyof typeof NOISE): number {
  const fa = mhz > 250 ? 0 : Math.max(0, NOISE[noise] - 27.7 * Math.log10(mhz));
  return -174 + 10 * Math.log10(12000) + 10 * Math.log10(10 ** 0.5 + 10 ** (fa / 10) - 1) + 7;
}

/** Assumptions about a repeater that no list gives. */
export const REPEATER = { watts: 40, gainDbi: 4, heights: [[10, 0.25], [20, 0.5], [40, 0.25]] as const, siteNoiseDb: 3 };
export const SIGMA = { path: 12, gear: 6 };
export type MyGear = { watts: number; gainDbi: number; lossDb: number };
/** Decibels to spare in each direction. */
export function margins(lossDb: number, outMhz: number, inMhz: number, me: MyGear, around: Surroundings): { hear: number; work: number } {
  const net = me.gainDbi - me.lossDb + REPEATER.gainDbi - lossDb;
  const dbm = (w: number) => 30 + 10 * Math.log10(w);
  return {
    hear: dbm(REPEATER.watts) + net - weakestFm(outMhz, around === 'city' ? 'city' : around === 'open' ? 'rural' : 'residential'),
    work: dbm(me.watts) + net - weakestFm(inMhz, 'rural') - REPEATER.siteNoiseDb,
  };
}
/** Normal distribution function, Abramowitz and Stegun 7.1.26. */
function phi(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const tail = (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)) / 2;
  return z >= 0 ? 1 - tail : tail;
}
export type Scenario = { weight: number; hear: number; work: number };
/** Chance that both directions work. The path error is common to both, so they must not be multiplied afterwards. */
export function bothWays(list: readonly Scenario[]): number {
  let two = 0, sum = 0;
  for (const s of list) for (let i = -24; i <= 24; i++) {
    const z = i / 6;
    const q = s.weight * Math.exp((-z * z) / 2);
    two += q * phi((s.hear - SIGMA.path * z) / SIGMA.gear) * phi((s.work - SIGMA.path * z) / SIGMA.gear);
    sum += q;
  }
  return two / sum;
}
export const wordFor = (two: number, rough: boolean): Word => (!Number.isFinite(two) ? 'none' : two >= 0.8 && !rough ? 'should' : two >= 0.25 ? 'may' : 'unlikely');
export const limitOf = (hear: number, work: number): 'hear' | 'work' | 'equal' => (Math.abs(hear - work) < 6 ? 'equal' : hear < work ? 'hear' : 'work');

// --- The list ---------------------------------------------------------------------------------------
export type Listing = {
  id: string; call: string; city: string; lat: number; lon: number; outMhz: number; inMhz: number; tone: string; mode: string; restriction: string; up: boolean;
  /** none: the listed point is not a real site. rough: known to about 1 km. */
  place: 'good' | 'rough' | 'none'; placeNote: string; also: string[];
};
export type Skipped = { offAir: number; noOffset: number; otherMode: number; duplicate: number };
export const bandOfReach = (mhz: number) => (mhz >= 144 && mhz <= 148 ? '2m' : mhz >= 420 && mhz <= 450 ? '70cm' : null);
const plain = (v: unknown, max = 60) => String(v ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const decimals = (x: number) => (String(x).split('.')[1] ?? '').length;
const spot = (r: any) => r.latitude + ',' + r.longitude;

/** Sort out the raw list. near says whether a point is close enough to matter. */
export function cleanList(raw: readonly any[], near: (p: { lat: number; lon: number }) => boolean, showOff: boolean): { list: Listing[]; skipped: Skipped } {
  const skipped: Skipped = { offAir: 0, noOffset: 0, otherMode: 0, duplicate: 0 };
  const calls = new Map<string, Set<string>>();
  for (const r of raw) if (r) (calls.get(spot(r)) ?? calls.set(spot(r), new Set()).get(spot(r))!).add(plain(r.callsign).toUpperCase());
  const kept: { l: Listing; fine: number }[] = [];
  for (const r of raw) {
    const [lat, lon, hz, offset] = [r?.latitude, r?.longitude, r?.frequency, r?.offset ?? 0];
    if (![lat, lon, hz, offset].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) continue;
    const band = bandOfReach(hz / 1e6);
    if (!band || !near({ lat, lon })) continue;
    const up = r.operational === 1;
    if (!up && !showOff) { skipped.offAir++; continue; }
    const mode = plain(r.mode, 20);
    if (/^(atv|ax\.?25)/i.test(mode)) { skipped.otherMode++; continue; }
    if (!offset || bandOfReach((hz + offset) / 1e6) !== band) { skipped.noOffset++; continue; }
    const fine = Math.max(decimals(lat), decimals(lon));
    const shared = calls.get(spot(r))!.size >= 5;
    kept.push({ fine, l: {
      id: String(r.id), call: plain(r.callsign, 20), city: plain(r.city), lat, lon, outMhz: hz / 1e6, inMhz: (hz + offset) / 1e6, tone: plain(r.encode, 20), mode, restriction: plain(r.restriction), up,
      place: shared || fine < 2 ? 'none' : fine === 2 ? 'rough' : 'good',
      placeNote: shared ? 'Many listings share this point, so it is probably not the real site.' : fine < 2 ? 'The listed location is too rough.' : fine === 2 ? 'The listed location is rough.' : '', also: [],
    } });
  }
  // The best listing of each repeater comes first.
  kept.sort((a, b) => Number(b.l.up) - Number(a.l.up) || b.fine - a.fine || Number(b.l.id) - Number(a.l.id));
  const list: Listing[] = [];
  for (const { l } of kept) {
    const same = list.find((o) => o.outMhz === l.outMhz && o.inMhz === l.inMhz && o.mode.toLowerCase() === l.mode.toLowerCase() && Math.abs(o.lat - l.lat) < 0.009 && Math.abs(o.lon - l.lon) * Math.cos((l.lat * Math.PI) / 180) < 0.009);
    if (!same) { list.push(l); continue; }
    skipped.duplicate++;
    if (same.call.toUpperCase() !== l.call.toUpperCase() && !same.also.includes(l.call)) same.also.push(l.call);
  }
  return { list, skipped };
}
/** The radio that covers a band, by the text its owner wrote. "12m" is not "2m". */
export const coversBand = (text: string, band: '2m' | '70cm') => (band === '2m' ? /(^|[^0-9])2\s*m\b|vhf/i : /(^|[^0-9])70\s*cm\b|uhf/i).test(text);

export type Outcome = 'worked' | 'heard' | 'no';
export const OUTCOME_WORDS: Record<Outcome, string> = { worked: 'You worked it', heard: 'You heard it', no: 'You could not reach it' };
/** Worked marks against the word shown when each was set. */
export type Score = { marked: number; shouldWorked: number; shouldTotal: number; unlikelyWorked: number; unlikelyTotal: number };
export type ReachItem = Omit<Listing, 'place' | 'placeNote' | 'up'> & {
  listedUp: boolean; km: number; bearing: number; result: Word; reason: string; limit: 'hear' | 'work' | 'equal'; hearDb: number | null; workDb: number | null; two: number | null; notes: string[]; mark?: { outcome: Outcome; at: number };
};
export type ReachReply = { listAt: number; stale: boolean; radiusKm: number; total: number; assumed: string[]; skipped: Skipped; missingTerrain: boolean; items: ReachItem[]; score: Score | null };
export type ReachDetail = { item: ReachItem; assumed: string[]; profile: null | { km: number[]; groundM: number[]; lineM: number[]; clearM: number[]; obstacle: { km: number; aboveM: number } | null } };
export const WORDS: Record<Word, string> = { should: 'Should reach', may: 'May reach', unlikely: 'Unlikely', none: 'Not calculated' };
/** A chance in words, because the number is an estimate. */
export const inTen = (p: number) => (p < 0.05 ? 'fewer than 1 in 20' : p > 0.95 ? 'more than 19 in 20' : p < 0.1 ? 'about 1 in 15' : 'about ' + Math.min(9, Math.round(p * 10)) + ' in 10');
