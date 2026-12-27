// Decides whether the map may tune to a spot, and in which mode. The server and the page use this same code.
//
// Rules: 47 CFR 97.301, 97.303, 97.305, 97.307 and 97.313, October 2025 edition, for ITU Region 2, and the
// 60 m rule in force from 13 February 2026 (FR Doc. 2026-00587). Read once by hand; the program never fetches them.

export const RULES = {
  date: '13 February 2026',
  sources: [
    ['47 CFR Part 97, October 2025', 'https://www.govinfo.gov/content/pkg/CFR-2025-title47-vol5/xml/CFR-2025-title47-vol5-part97.xml'],
    ['60 m rule, in force 13 February 2026', 'https://www.govinfo.gov/content/pkg/FR-2026-01-14/html/2026-00587.htm'],
  ],
} as const;

export type Licence = 'none' | 'technician' | 'general' | 'advanced' | 'extra';
export type TunePlan =
  /** rigMode is a Hamlib mode name. */
  | { ok: true; hz: number; rigMode: string; modeGuessed: boolean; note?: string }
  | { ok: false; reason: string; /** Refused only because nobody can say which mode it is, not because of the licence. */ modeUnknown?: true };
export type TuneRequest = { mhz: number; mode?: string; /** Spot text, which may name a mode. */ info?: string; licence: Licence; extraMarginHz: number };

export const CHOOSE_CLASS = 'Choose your licence class under Setup, Tuning.';
export const LICENCES = { technician: 'Technician', general: 'General', advanced: 'Advanced', extra: 'Amateur Extra' } as const;

type Class = keyof typeof LICENCES;
/** Lowest and highest frequency in Hz. */
export type Range = readonly [lo: number, hi: number];
/** phone is SSB and AM. FM has narrower limits, see fmRanges(). */
export type BandRules = { band: string; cw: readonly Range[]; data: readonly Range[]; phone: readonly Range[] };

const all = (band: string, r: Range): BandRules => ({ band, cw: [r], data: [r], phone: [r] });
const B160 = all('160 m', [1_800_000, 2_000_000]);
const B30: BandRules = { band: '30 m', cw: [[10_100_000, 10_150_000]], data: [[10_100_000, 10_150_000]], phone: [] };
const B17: BandRules = { band: '17 m', cw: [[18_068_000, 18_168_000]], data: [[18_068_000, 18_110_000]], phone: [[18_110_000, 18_168_000]] };
const B12: BandRules = { band: '12 m', cw: [[24_890_000, 24_990_000]], data: [[24_890_000, 24_930_000]], phone: [[24_930_000, 24_990_000]] };
const B10: BandRules = { band: '10 m', cw: [[28_000_000, 29_700_000]], data: [[28_000_000, 28_300_000]], phone: [[28_300_000, 29_700_000]] };
/** The same for every class: 97.301(a). 219-220 MHz is left out on purpose. */
const VHF: BandRules[] = [
  { band: '6 m', cw: [[50_000_000, 54_000_000]], data: [[50_100_000, 54_000_000]], phone: [[50_100_000, 54_000_000]] },
  { band: '2 m', cw: [[144_000_000, 148_000_000]], data: [[144_100_000, 148_000_000]], phone: [[144_100_000, 148_000_000]] },
  all('1.25 m', [222_000_000, 225_000_000]), all('70 cm', [420_000_000, 450_000_000]), all('33 cm', [902_000_000, 928_000_000]),
];
/** 60 m is not here: it has rules of its own, below. 2200 m and 630 m are left out on purpose. */
export const TABLE: Record<Class, readonly BandRules[]> = {
  // 97.301(e). 97.307(f)(9) leaves only CW on 80, 40 and 15 m; (f)(10) adds SSB, and no AM or FM, on 28.3-28.5.
  technician: [
    { band: '80 m', cw: [[3_525_000, 3_600_000]], data: [], phone: [] },
    { band: '40 m', cw: [[7_025_000, 7_125_000]], data: [], phone: [] },
    { band: '15 m', cw: [[21_025_000, 21_200_000]], data: [], phone: [] },
    { band: '10 m', cw: [[28_000_000, 28_500_000]], data: [[28_000_000, 28_300_000]], phone: [[28_300_000, 28_500_000]] },
    ...VHF,
  ],
  // 97.301(d)
  general: [
    B160,
    { band: '80 m', cw: [[3_525_000, 3_600_000], [3_800_000, 4_000_000]], data: [[3_525_000, 3_600_000]], phone: [[3_800_000, 4_000_000]] },
    { band: '40 m', cw: [[7_025_000, 7_125_000], [7_175_000, 7_300_000]], data: [[7_025_000, 7_125_000]], phone: [[7_175_000, 7_300_000]] },
    B30,
    { band: '20 m', cw: [[14_025_000, 14_150_000], [14_225_000, 14_350_000]], data: [[14_025_000, 14_150_000]], phone: [[14_225_000, 14_350_000]] },
    B17,
    { band: '15 m', cw: [[21_025_000, 21_200_000], [21_275_000, 21_450_000]], data: [[21_025_000, 21_200_000]], phone: [[21_275_000, 21_450_000]] },
    B12, B10, ...VHF,
  ],
  // 97.301(c)
  advanced: [
    B160,
    { band: '80 m', cw: [[3_525_000, 3_600_000], [3_700_000, 4_000_000]], data: [[3_525_000, 3_600_000]], phone: [[3_700_000, 4_000_000]] },
    { band: '40 m', cw: [[7_025_000, 7_300_000]], data: [[7_025_000, 7_125_000]], phone: [[7_125_000, 7_300_000]] },
    B30,
    { band: '20 m', cw: [[14_025_000, 14_150_000], [14_175_000, 14_350_000]], data: [[14_025_000, 14_150_000]], phone: [[14_175_000, 14_350_000]] },
    B17,
    { band: '15 m', cw: [[21_025_000, 21_200_000], [21_225_000, 21_450_000]], data: [[21_025_000, 21_200_000]], phone: [[21_225_000, 21_450_000]] },
    B12, B10, ...VHF,
  ],
  // 97.301(b)
  extra: [
    B160,
    { band: '80 m', cw: [[3_500_000, 4_000_000]], data: [[3_500_000, 3_600_000]], phone: [[3_600_000, 4_000_000]] },
    { band: '40 m', cw: [[7_000_000, 7_300_000]], data: [[7_000_000, 7_125_000]], phone: [[7_125_000, 7_300_000]] },
    B30,
    { band: '20 m', cw: [[14_000_000, 14_350_000]], data: [[14_000_000, 14_150_000]], phone: [[14_150_000, 14_350_000]] },
    B17,
    { band: '15 m', cw: [[21_000_000, 21_450_000]], data: [[21_000_000, 21_200_000]], phone: [[21_200_000, 21_450_000]] },
    B12, B10, ...VHF,
  ],
};

/** 60 m, for General and above: one band at low power, and four channels by exact dial frequency. */
export const SIXTY = {
  band: [5_351_500, 5_366_500] as Range,
  usbDials: [5_330_500, 5_346_500, 5_371_500, 5_403_500],
  cwDials: [5_332_000, 5_348_000, 5_373_000, 5_405_000],
  bandNote: '9.15 W ERP limit. You must not interfere with primary users.',
  channelNote: '100 W ERP limit. Use a filter of 2.8 kHz or less.',
};
export const has60 = (l: Licence) => l === 'general' || l === 'advanced' || l === 'extra';

type RigMode = 'CW' | 'RTTY' | 'USB' | 'LSB' | 'AM' | 'FM' | 'PKTUSB' | 'PKTLSB';
/**
 * How far a signal is taken to reach below and above the dial, in Hz. These are cautious design choices, not
 * FCC numbers. The owner can add to them (extraMarginHz) but never reduce them.
 */
const REACH: Record<RigMode, Range> = {
  USB: [0, 4000], LSB: [4000, 0], PKTUSB: [0, 3000], PKTLSB: [3000, 0], CW: [500, 500], RTTY: [3000, 3000], AM: [5000, 5000], FM: [10000, 10000],
};
const REACH_60 = 3000;
const NAMES: Record<RigMode, string> = { USB: 'USB voice', LSB: 'LSB voice', PKTUSB: 'USB data', PKTLSB: 'LSB data', CW: 'CW', RTTY: 'RTTY', AM: 'AM', FM: 'FM' };
export const modeName = (rigMode: string) => NAMES[rigMode as RigMode] ?? rigMode;

/** FM is offered only at 29.0-29.7 MHz and above 50 MHz. */
export const fmRanges = (l: Class): Range[] => TABLE[l].flatMap((b) => b.phone).flatMap(([lo, hi]): Range[] => (lo > 50e6 ? [[lo, hi]] : hi === 29_700_000 ? [[29_000_000, hi]] : []));
function rangesFor(l: Class, m: RigMode): readonly Range[] {
  if (m === 'FM') return fmRanges(l);
  if (m === 'AM' && l === 'technician') return VHF.flatMap((b) => b.phone);
  const k = m === 'CW' ? 'cw' : m === 'RTTY' || m === 'PKTUSB' || m === 'PKTLSB' ? 'data' : 'phone';
  return TABLE[l].flatMap((b) => b[k]);
}

// --- Choosing the mode --------------------------------------------------------------------------------
type Wanted = RigMode | 'SSB' | 'DATA';
const DATA = 'FT8|FT4|FST4W?|JT\\d*|JS8(?:CALL)?|(?:[BQ]?PSK)\\d*|MFSK\\d*|OLIVIA|CONTESTIA|HELL|WSPR|Q65|MSK144|VARA|ARDOP|PACTOR|DATA|DIGI|DIGITAL|PKTUSB|PKT';
const word = (w: string): Wanted | null => {
  w = w.toUpperCase();
  if (/^(CW|RTTY|USB|LSB|AM|FM|PKTLSB)$/.test(w)) return w as RigMode;
  if (/^(SSB|PH|PHONE)$/.test(w)) return 'SSB';
  return new RegExp('^(?:' + DATA + ')$').test(w) ? 'DATA' : null;
};
/** The first word in the text of a spot that names a mode. "I am" and "10 AM" do not. */
function wordIn(text: string): string {
  const words = text.split(/[^A-Za-z0-9]+/).filter(Boolean);
  for (const [i, w] of words.entries()) {
    if (/^am$/i.test(w) && (w !== 'AM' || /^(I|\d+)$/i.test(words[i - 1] ?? ''))) continue;
    if (word(w)) return w;
  }
  return '';
}
/** Usual dial frequencies. */
const FT8 = [
  1_840_000, 3_573_000, 5_357_000, 7_074_000, 10_136_000, 14_074_000, 18_100_000, 21_074_000, 24_915_000, 28_074_000, 50_313_000, 144_174_000,
];
const FT4 = [
  3_575_000, 7_047_500, 10_140_000, 14_080_000, 18_104_000, 21_140_000, 24_919_000, 28_180_000, 50_318_000,
];
const EITHER = [...FT8, ...FT4].sort((a, b) => b - a);
/**
 * The usual dial at or up to 3 kHz below, because some feeds report the signal and not the dial. FT8 and FT4 have
 * dials of their own. Other named modes, such as JS8, WSPR and PSK31, are found elsewhere, so they are never moved.
 */
const dialBelow = (hz: number, name: string) =>
  (name === 'FT8' ? FT8 : name === 'FT4' ? FT4 : /^(|DATA|DIGI|DIGITAL|PKTUSB|PKT)$/.test(name) ? EITHER : []).find((d) => hz >= d && hz - d <= 3000);

const inside = (lo: number, hi: number, list: readonly Range[]) => list.some(([a, b]) => lo >= a && hi <= b);
const no = (reason: string): TunePlan => ({ ok: false, reason });
const UNKNOWN: TunePlan = { ok: false, reason: 'The mode of this spot is unknown.', modeUnknown: true };

export function planTune({ mhz, mode, info, licence, extraMarginHz }: TuneRequest): TunePlan {
  if (!Object.hasOwn(LICENCES, licence)) return no(CHOOSE_CLASS);
  const cls = licence as Class;
  if (typeof mhz !== 'number' || !Number.isFinite(mhz) || mhz <= 0) return no('That is not a usable frequency.');
  if (!Number.isFinite(extraMarginHz) || extraMarginHz < 0) return no('The extra distance from band edges is not usable.');
  let hz = Math.round(mhz * 1e6);
  const on60 = hz > 5_000_000 && hz < 6_000_000;
  // Extra has every band this program knows, so its table says what is an amateur band at all.
  if (!on60 && !inside(hz, hz, TABLE.extra.flatMap((b) => b.cw))) return no('That frequency is outside the amateur bands');

  const given = word(String(mode ?? '').trim());
  const name = (given ? String(mode).trim() : wordIn(String(info ?? ''))).toUpperCase();
  let want = word(name);
  const dial = dialBelow(hz, name);
  if (!want) {
    // Never a guess from the frequency alone on 60 m or above 30 MHz, nor among the digital signals of 30 m.
    if (on60 || hz > 30e6) return UNKNOWN;
    if (dial) want = 'DATA';
    else if (hz >= 10_130_000 && hz <= 10_150_000) return UNKNOWN;
    else want = inside(hz, hz, rangesFor(cls, 'USB')) ? 'SSB' : 'CW';
  }
  const m: RigMode = want === 'DATA' ? 'PKTUSB' : want === 'SSB' ? (hz < 10e6 && !on60 ? 'LSB' : 'USB') : want;
  let note = '';
  if (m === 'PKTUSB' && dial && dial !== hz) {
    hz = dial;
    note = 'This is the usual dial frequency for digital modes here.';
  }
  const yes = (more = ''): TunePlan => {
    const n = [note, more].filter(Boolean).join(' ');
    return { ok: true, hz, rigMode: m, modeGuessed: !given, ...(n ? { note: n } : {}) };
  };
  const at = (hz / 1e6).toFixed(4) + ' MHz';

  if (on60) {
    if (!has60(licence)) return no(LICENCES[cls] + ' class may not use 60 m.');
    if (m !== 'CW' && m !== 'USB' && m !== 'PKTUSB') return no('On 60 m the map tunes only CW, USB voice and USB data.');
    // A channel is one exact frequency, so an extra distance from band edges has no meaning there.
    if ((m === 'CW' ? SIXTY.cwDials : SIXTY.usbDials).includes(hz)) return yes(SIXTY.channelNote);
    const [below, above] = m === 'CW' ? REACH.CW : [0, REACH_60];
    if (inside(hz - (below && below + extraMarginHz), hz + above + extraMarginHz, [SIXTY.band])) return yes(SIXTY.bandNote);
    return no(at + ' is not a 60 m channel, or the signal would pass the edge of the band.');
  }
  const ranges = rangesFor(cls, m);
  const [below, above] = REACH[m];
  if (!inside(hz - (below && below + extraMarginHz), hz + (above && above + extraMarginHz), ranges)) {
    return no(inside(hz, hz, ranges) ? 'Too close to the edge: ' + NAMES[m] + ' at ' + at + ' would pass the limit of ' + LICENCES[cls] + ' class.'
      : LICENCES[cls] + ' class: the map does not tune ' + NAMES[m] + ' at ' + at + '.');
  }
  // 97.313(c)
  return yes(hz < 30e6 && (licence === 'technician' || (hz >= 10_100_000 && hz <= 10_150_000)) ? '200 W limit.' : '');
}
