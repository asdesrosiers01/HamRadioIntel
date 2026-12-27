// Reads APRS packets. Pure: the same code serves the Internet and the radio. Anything malformed gives null.
import type { Kind, Weather } from '../../../shared/features/aprs.ts';

/** used: this digipeater has repeated the packet. */
export type Hop = { call: string; used: boolean };
export type Packet = { source: string; dest: string; path: Hop[]; payload: Buffer };
export type Fix = {
  lat: number; lon: number; ambiguityKm: number; symbol: string; course: number | null; speedKt: number | null;
  altM: number | null; rangeKm: number | null; comment: string; weather: Weather | null;
};
export type Report =
  | { type: 'position'; fix: Fix }
  | { type: 'object'; name: string; killed: false; fix: Fix }
  | { type: 'object'; name: string; killed: true }
  | { type: 'weather'; weather: Weather }
  | { type: 'status'; text: string }
  | { type: 'message'; to: string; text: string };

const FT = 0.3048;
/** Free text. Structure is read one character per byte; only this is decoded as UTF-8. */
const text = (s: string) => Buffer.from(s, 'latin1').toString('utf8').replace(/[\x00-\x1f\x7f-\x9f\u{2028}-\u{202e}\u{2066}-\u{2069}]/gu, ' ').trim().slice(0, 200);
const round = (v: number, d: number) => Number(v.toFixed(d));

/** SOURCE>DEST,PATH:payload, as sent by Internet servers and inside third-party packets. */
export function parseLine(line: Buffer): Packet | null {
  const colon = line.indexOf(58);
  if (colon < 3 || colon + 1 >= line.length) return null;
  const m = /^([A-Za-z0-9-]{1,9})>([A-Za-z0-9-]{1,9})((?:,[A-Za-z0-9-]{1,20}\*?){0,20})$/.exec(line.toString('latin1', 0, colon));
  if (!m) return null;
  const hops = m[3].split(',').slice(1);
  // A star marks the last digipeater that repeated it, and so all before it.
  const star = hops.findLastIndex((h) => h.endsWith('*'));
  return { source: m[1], dest: m[2], path: hops.map((h, i) => ({ call: h.replace('*', ''), used: i <= star })), payload: Buffer.from(line.subarray(colon + 1)) };
}

/** Size in minutes of the box that a position lies in, by the number of digits left blank. */
const BOX_MINUTES = [0, 0.1, 1, 10, 60];
function place(latDeg: number, latMin: number, south: boolean, lonDeg: number, lonMin: number, west: boolean, blanks: number) {
  if (latMin >= 60 || lonMin >= 60 || (!latDeg && !latMin && !lonDeg && !lonMin)) return null;
  const half = BOX_MINUTES[blanks] / 2;
  const lat = (latDeg + (latMin + half) / 60) * (south ? -1 : 1);
  const lon = (lonDeg + (lonMin + half) / 60) * (west ? -1 : 1);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  // Half the diagonal, so that the circle holds the whole box.
  return { lat, lon, ambiguityKm: round(half * 1.852 * Math.SQRT2, 2) };
}
/** Blank digits must be the last ones. n is how many; d has zeros in their place. */
const blanked = (d: string) => (/^\d* *$/.test(d) ? { n: d.length - d.trimEnd().length, d: d.replace(/ /g, '0') } : null);

const NO_WEATHER: Weather = { windDeg: null, windMph: null, gustMph: null, tempC: null, humidity: null, pressureHpa: null, rain1hMm: null, rain24hMm: null, rainTodayMm: null };
/** Dots or spaces mean missing: null, not 0. */
const value = (s: string) => (/^\d+$/.test(s) ? Number(s) : null);
/** Reads weather fields until something else comes, which is the rest. */
function readWeather(s: string, wind: Partial<Weather>): { weather: Weather | null; rest: string } {
  const w = { ...NO_WEATHER, ...wind };
  const rain = (v: number | null) => (v === null ? null : round(v * 0.254, 1));
  let direction = false;
  let speed = false;
  for (let m; (m = /^([csgtrpPLlhb])/.exec(s)); ) {
    const key = m[1];
    const raw = s.slice(1, 1 + (key === 'h' ? 2 : key === 'b' ? 5 : 3));
    if (raw.length < 2 || (key !== 'h' && raw.length < 3) || (key === 'b' && raw.length < 5) || !/^(-?\d+|[. ]+)$/.test(raw)) break;
    const v = value(raw);
    if (key === 'c') { w.windDeg = v !== null && v <= 360 ? v : null; direction = true; }
    // s is wind speed once, after c. Otherwise it is snow, which is not shown.
    else if (key === 's') { if (direction && !speed) { w.windMph = v; speed = true; } }
    else if (key === 'g') w.gustMph = v;
    else if (key === 't') w.tempC = /\d/.test(raw) ? round(((Number(raw) - 32) * 5) / 9, 1) : null;
    else if (key === 'r') w.rain1hMm = rain(v);
    else if (key === 'p') w.rain24hMm = rain(v);
    else if (key === 'P') w.rainTodayMm = rain(v);
    else if (key === 'h') w.humidity = v === 0 ? 100 : v;
    else if (key === 'b') w.pressureHpa = v ? v / 10 : null;
    s = s.slice(1 + raw.length);
  }
  return { weather: Object.values(w).some((v) => v !== null) ? w : null, rest: s };
}

const b91 = (s: string) => { let n = 0; for (const c of s) n = n * 91 + c.charCodeAt(0) - 33; return n; };
/** 0 means not known; north is 360. */
const validCourse = (v: number | null) => (v !== null && v >= 1 && v <= 360 ? v : null);
/** The coded forms can give heights that make no sense. */
const height = (m: number | null) => (m === null || m > 100000 ? null : Math.round(m));

/** A position in either form, with everything after it. */
function readPosition(s: string): Fix | null {
  let p: { lat: number; lon: number; ambiguityKm: number } | null;
  let symbol: string;
  let rest: string;
  let course: number | null = null;
  let speedKt: number | null = null;
  let altM: number | null = null;
  let rangeKm: number | null = null;
  let wind: Partial<Weather> = {};
  const u = /^(\d\d)([\d ]{2})\.([\d ]{2})([NSns])([/\\0-9A-Z])(\d{3})([\d ]{2})\.([\d ]{2})([EWew])([!-~])/.exec(s);
  if (u) {
    const lat = blanked(u[2] + u[3]);
    const lon = blanked(u[7] + u[8]);
    if (!lat || !lon) return null;
    p = place(Number(u[1]), Number(lat.d) / 100, /s/i.test(u[4]), Number(u[6]), Number(lon.d) / 100, /w/i.test(u[9]), Math.max(lat.n, lon.n));
    symbol = u[5] + u[10];
    rest = s.slice(19);
    const x = /^(\d{3}|[. ]{3})\/(\d{3}|[. ]{3})/.exec(rest);
    if (x && (value(x[1]) ?? 0) <= 360) {
      rest = rest.slice(7);
      // The APRS specification contradicts itself on the unit of this wind speed: knots in one place, miles
      // per hour in another. It is read as miles per hour here.
      if (u[10] === '_') wind = { windDeg: value(x[1]), windMph: value(x[2]) };
      else { course = validCourse(value(x[1])); speedKt = value(x[2]); }
    }
  } else {
    const c = /^([/\\A-Za-j])([!-{]{4})([!-{]{4})([!-~])([ -{])([ -~])([ -~])/.exec(s);
    if (!c) return null;
    const lat = 90 - b91(c[2]) / 380926;
    const lon = -180 + b91(c[3]) / 190463;
    if (lat < -90 || lon > 180 || (Math.abs(lat) < 1e-4 && Math.abs(lon) < 1e-4)) return null;
    p = { lat, lon, ambiguityKm: 0 };
    // A digit cannot come first in this form, so overlays 0 to 9 are sent as a to j.
    symbol = (/[a-j]/.test(c[1]) ? String(c[1].charCodeAt(0) - 97) : c[1]) + c[4];
    rest = s.slice(13);
    const [a, b, t] = [c[5], c[6], c[7]].map((x) => x.charCodeAt(0) - 33);
    if (a >= 0 && b >= 0 && b < 91) {
      if (t >= 0 && (t & 0x18) === 0x10) altM = 1.002 ** (a * 91 + b) * FT;
      else if (a === 90) rangeKm = round(2 * 1.08 ** b * 1.609344, 1);
      else if (c[4] === '_') wind = { windDeg: a * 4, windMph: round((1.08 ** b - 1) * 1.15078, 1) };
      else { course = a ? a * 4 : 360; speedKt = round(1.08 ** b - 1, 1); }
    }
  }
  if (!p) return null;
  let weather: Weather | null = null;
  if (symbol[1] === '_') ({ weather, rest } = readWeather(rest, wind));
  const alt = /\/A=(-\d{5}|\d{6})/.exec(rest);
  if (alt) { altM = Number(alt[1]) * FT; rest = rest.replace(alt[0], ''); }
  return { ...p, symbol, course, speedKt, altM: height(altM), rangeKm, comment: text(rest), weather };
}

/** Mic-E: the latitude is in the destination address, the rest in the first bytes of the payload. */
function readMicE(dest: string, s: string): Fix | null {
  if (s.length < 9 || !/^[0-9A-LP-Z]{3}[0-9LP-Z]{3}(-\d+)?$/.test(dest)) return null;
  const digit = (c: string) => (/\d/.test(c) ? c : /[KLZ]/.test(c) ? ' ' : String((c.charCodeAt(0) - 65) % 15));
  const lat = [...dest.slice(0, 6)].map(digit).join('');
  const min = blanked(lat.slice(2));
  if (!min || lat.slice(0, 2).includes(' ')) return null;
  const high = (i: number) => dest[i] >= 'P';
  const [d0, m0, h, sp, dc, se] = [1, 2, 3, 4, 5, 6].map((i) => s.charCodeAt(i) - 28);
  let deg = d0 + (high(4) ? 100 : 0);
  if (deg >= 180 && deg <= 189) deg -= 80; else if (deg >= 190 && deg <= 199) deg -= 190;
  const lonMin = m0 >= 60 ? m0 - 60 : m0;
  if (deg < 0 || deg > 179 || lonMin < 0 || lonMin > 59 || h < 0 || h > 99) return null;
  if (!/^[!-~][/\\0-9A-Z]$/.test(s.slice(7, 9))) return null;
  // Digits left out of the latitude are not known in the longitude either.
  const keep = Number((String(lonMin).padStart(2, '0') + String(h).padStart(2, '0')).slice(0, 4 - min.n).padEnd(4, '0'));
  const p = place(Number(lat.slice(0, 2)), Number(min.d) / 100, !high(3), deg, keep / 100, high(5), min.n);
  if (!p) return null;
  let speedKt: number | null = null;
  let course: number | null = null;
  if (sp >= 0 && dc >= 0 && se >= 0 && sp < 100 && dc < 100 && se < 100) {
    speedKt = sp * 10 + Math.floor(dc / 10);
    if (speedKt >= 800) speedKt -= 800;
    course = (dc % 10) * 100 + se;
    course = validCourse(course >= 400 ? course - 400 : course);
  }
  let rest = s.slice(9);
  // Many radios put a type character first and, after ` and ', two characters for the model at the end.
  const type = /^[ >\]`']/.exec(rest)?.[0];
  if (type) { rest = rest.slice(1); if ((type === '`' || type === "'") && rest.length >= 2) rest = rest.slice(0, -2); }
  let altM: number | null = null;
  const a = /^([!-{]{3})\}/.exec(rest);
  if (a) { altM = b91(a[1]) - 10000; rest = rest.slice(4); }
  return { ...p, symbol: s[8] + s[7], course, speedKt, altM: height(altM), rangeKm: null, comment: text(rest), weather: null };
}

/** The sender asks that packets with this mark are not kept. */
export const isPrivate = (p: Packet) => p.payload.includes('!x!');

export function parsePayload(p: Pick<Packet, 'dest' | 'payload'>): Report | null {
  const s = p.payload.toString('latin1');
  const position = (from: number): Report | null => { const fix = readPosition(s.slice(from)); return fix && { type: 'position', fix }; };
  const object = (name: string, killed: boolean, from: number): Report | null => {
    const n = text(name);
    if (!n) return null;
    if (killed) return { type: 'object', name: n, killed };
    const fix = readPosition(s.slice(from));
    return fix && { type: 'object', name: n, killed, fix };
  };
  switch (s[0]) {
    case '!': case '=': return position(1);
    case '/': case '@': return /^.\d{6}[zh/]/.test(s) ? position(8) : null;
    case '`': case "'": { const fix = readMicE(p.dest, s); return fix && { type: 'position', fix }; }
    case ';': return /^;[ -~]{9}[*_]/.test(s) ? object(s.slice(1, 10), s[10] === '_', 18) : null;
    case ')': { const m = /^\)([^!_]{3,9})([!_])/.exec(s); return m && object(m[1], m[2] === '_', m[0].length); }
    case '_': { const w = /^_\d{8}/.test(s) ? readWeather(s.slice(9), {}).weather : null; return w && { type: 'weather', weather: w }; }
    case '>': { const t = text(s.slice(1).replace(/^\d{6}z/, '')); return t ? { type: 'status', text: t } : null; }
    case ':': {
      const m = /^:([ -~]{9}):(.*)$/s.exec(s);
      if (!m || !m[1].trim()) return null;
      // Receipts, and the names and scales of telemetry, are not messages between people.
      if (/^(ack|rej)[A-Za-z0-9}]{1,5}\s*$|^(PARM|UNIT|EQNS|BITS)\./.test(m[2])) return null;
      return { type: 'message', to: m[1].trim(), text: text(m[2].replace(/\{[A-Za-z0-9}]{1,8}\s*$/, '')) };
    }
    default: return null;
  }
}

/** What to draw. The symbol is the table or overlay character, then the symbol character. */
export function kindOf(symbol: string): Kind {
  const code = symbol[1];
  const primary = symbol[0] === '/';
  // The same letter in the other table is a rocket, not a balloon.
  if (symbol === '/O') return 'balloon';
  if (code === '_' || symbol === '/W') return 'weather';
  if (code === '-') return 'house';
  if (code === '#' || code === '&' || symbol === '/r') return 'digipeater';
  return (primary ? '>kuvjUbR<fa' : '>kuvj').includes(code) ? 'car' : 'other';
}
