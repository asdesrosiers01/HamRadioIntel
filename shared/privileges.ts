// Decides whether the map may tune to a spot, and in which mode. Stub: it checks only that the frequency
// is in an amateur band. The licence limits come with the privileges feature; keep these signatures.
import { bandOf } from './bands.ts';

export type Licence = 'none' | 'technician' | 'general' | 'advanced' | 'extra';
export type TunePlan =
  /** rigMode is a Hamlib mode name. Empty means leave the radio's mode alone. */
  | { ok: true; hz: number; rigMode: string; modeGuessed: boolean; note?: string }
  | { ok: false; reason: string };
export type TuneRequest = { mhz: number; mode?: string; /** Spot text, which may name a mode. */ info?: string; licence: Licence; extraMarginHz: number };

export function planTune({ mhz, mode }: TuneRequest): TunePlan {
  if (!Number.isFinite(mhz) || !bandOf(mhz)) return { ok: false, reason: 'That frequency is outside the amateur bands' };
  const rigMode = !mode ? ''
    : /^(CW|RTTY)$/i.test(mode) ? mode.toUpperCase()
    : /^(SSB|PH)$/i.test(mode) ? (mhz < 10 && !(mhz > 5 && mhz < 6) ? 'LSB' : 'USB')
    : /^FT|DATA|PSK|JT/i.test(mode) ? 'PKTUSB' : '';
  return { ok: true, hz: Math.round(mhz * 1e6), rigMode, modeGuessed: false };
}
