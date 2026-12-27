import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'balloons', title: 'Balloons', group: 'alerts',
  note: 'Weather and amateur balloons. Balloons that use APRS are shown once APRS is on.',
  fields: [
    { type: 'bool', key: 'alertOn', label: 'Alert me when a balloon is near', default: true },
    { type: 'num', key: 'miles', label: 'Alert within', unit: 'miles', default: 50, min: 1, max: 500 },
    { type: 'bool', key: 'landingAlert', label: 'Alert me when a landing is predicted near', help: 'Uses the same distance. Predictions come from SondeHub only, and can be far off.', default: false },
    { type: 'num', key: 'freshMinutes', label: 'Ignore positions older than', unit: 'minutes', default: 10, min: 1, max: 60 },
    { type: 'bool', key: 'possibleToo', label: 'Also alert for APRS stations that may be balloons', default: false },
    { type: 'bool', key: 'sondehubOn', label: 'Use SondeHub', connects: true, default: false,
      help: "SondeHub's operators have complained about apps written with AI, like this one. Please ask support@sondehub.org before turning this on. It receives your rounded location and which balloons you watch." },
    { type: 'num', key: 'watchKm', label: 'Follow SondeHub balloons within', unit: 'km', default: 400, min: 100, max: 1000 },
    { type: 'bool', key: 'amateur', label: 'Include amateur balloons from SondeHub', default: true },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];

export type Phase = 'climbing' | 'falling' | 'level' | 'landed' | 'unknown';
export type Balloon = {
  id: string; kind: 'radiosonde' | 'amateur' | 'aprs'; source: 'SondeHub' | 'APRS'; strength: 'likely' | 'possible';
  lat: number; lon: number; altM: number | null; climbMs: number | null; phase: Phase; mhz: number | null; type: string;
  /** When it was heard. */
  time: number;
  km: number; miles: number; bearing: number;
  /** Oldest first, ending at the present position. */
  track: [lon: number, lat: number][];
  /** A prediction, never a fact. */
  landing: { lat: number; lon: number; time: number | null; miles: number } | null;
};
/** What GET /api/balloons answers. unknown means APRS is on but could not listen; reason says why. */
export type BalloonsReply = {
  balloons: Balloon[];
  sources: { aprs: 'on' | 'unknown' | 'off'; aprsReason: string; sondehub: string; sondehubDetail: string; /** Balloons that were already in the air may be missing. */ sondehubGap?: boolean };
};
export const GAP = 'SondeHub has not told which balloons were already in the air';
/** Why balloons can be missing from the list, or ''. */
export const sourceProblem = (s: Partial<BalloonsReply['sources']>): string => [
  s.aprs === 'unknown' ? s.aprsReason || 'APRS could not listen' : '',
  ['connecting', 'waiting', 'blocked', 'error', 'quiet'].includes(s.sondehub ?? '') ? 'SondeHub: ' + (s.sondehubDetail || s.sondehub) : s.sondehubGap ? GAP : '',
].filter(Boolean).join('. ');
export const KIND_NAMES: Record<Balloon['kind'], string> = { radiosonde: 'Weather balloon', amateur: 'Amateur balloon', aprs: 'APRS balloon' };
export const direction = (deg: number) => ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(deg / 45) % 8];
export const milesText = (m: number) => (m < 1 ? 'less than 1 mile' : Math.round(m) === 1 ? '1 mile' : Math.round(m).toLocaleString('en-US') + ' miles');
export const heightText = (m: number | null) => (m === null ? 'height unknown' : Math.round(m / 0.3048).toLocaleString('en-US') + ' ft (' + Math.round(m).toLocaleString('en-US') + ' m)');
export const phaseText = (p: Phase) => (p === 'unknown' ? '' : p);
export const mhzText = (mhz: number | null) => (mhz === null ? 'frequency unknown' : mhz.toFixed(3) + ' MHz');
