// Settings for the parts that ship with the program itself.
import { KINDS } from './notices.ts';
import type { Section, SettingsOf } from './sections.ts';

const kinds = Object.entries(KINDS).map(([k, v]) => [k, v.name] as const);

export const alerts = {
  id: 'alerts', title: 'Alerts', group: 'alerts',
  note: 'Alerts are checked only while a page of this program is open, and for 10 minutes after. Do not rely on them for safety.',
  fields: [
    { key: 'on', type: 'bool', label: 'Check for alerts', default: true },
    { key: 'quietOn', type: 'bool', label: 'Quiet hours', default: true, help: 'Alerts wait until quiet hours end. Those still true then come as one summary.' },
    { key: 'quietFrom', type: 'time', label: 'Quiet from', default: '22:00', help: 'By the clock of the computer that runs the program.' },
    { key: 'quietTo', type: 'time', label: 'Quiet until', default: '07:00' },
    { key: 'through', type: 'many', label: 'Alert during quiet hours', default: ['weather'], options: kinds },
    { key: 'maxPerHour', type: 'num', label: 'Most alerts in an hour', default: 6, min: 1, max: 60, step: 1, help: 'Extra alerts become one line. Weather and lightning are never limited.' },
    { key: 'sound', type: 'bool', label: 'Play a sound', default: false },
  ],
} as const satisfies Section;

export const weather = {
  id: 'weather', title: 'Severe weather', group: 'alerts',
  note: 'United States only. The National Weather Service gets your location rounded to 0.1 degree to find your zones. Rounding can pick a neighbouring zone; correct it below.',
  fields: [
    { key: 'on', type: 'bool', label: 'Alert me', default: true },
    { key: 'minSeverity', type: 'choice', label: 'Lowest severity', default: 'Severe', options: [['Severe', 'Severe'], ['Extreme', 'Extreme']] },
    { key: 'office', type: 'text', label: 'Forecast office', default: '', max: 3, pattern: '([A-Z]{3})?', help: 'Three capital letters. Leave blank to look it up.' },
    { key: 'zones', type: 'text', label: 'Zones', default: '', max: 100, pattern: '([A-Z]{2}[CZ][0-9]{3}([ ]*,[ ]*[A-Z]{2}[CZ][0-9]{3})*)?', help: 'Forecast and county zones, such as KSZ008, KSC123. Leave blank to look them up.' },
  ],
} as const satisfies Section;

export const flare = {
  id: 'flare', title: 'Solar flares', group: 'alerts',
  fields: [
    { key: 'on', type: 'bool', label: 'Alert me', default: true },
    { key: 'minClass', type: 'choice', label: 'Smallest flare', default: 'M5', options: [['M1', 'M1'], ['M5', 'M5'], ['X1', 'X1'], ['X10', 'X10']] },
    { key: 'daylightOnly', type: 'bool', label: 'Only while the sun is up here', default: true, help: 'Flares fade HF signals on the sunlit side of the Earth.' },
  ],
} as const satisfies Section;

export const aurora = {
  id: 'aurora', title: 'Aurora', group: 'alerts',
  fields: [
    { key: 'on', type: 'bool', label: 'Alert me', default: true },
    { key: 'kp', type: 'num', label: 'Kp at or above', default: 6, min: 1, max: 9, step: 0.5 },
    { key: 'overheadPct', type: 'num', label: 'Or chance overhead at or above', default: 20, min: 1, max: 100, step: 1, unit: '%' },
  ],
} as const satisfies Section;

export const passes = {
  id: 'passes', title: 'Satellite passes', group: 'alerts',
  note: 'Choose satellites, lowest elevation and lead time in the Sky tab.',
  fields: [{ key: 'on', type: 'bool', label: 'Alert me before a pass', default: true }],
} as const satisfies Section;

export type AlertSettings = SettingsOf<typeof alerts>;
export type WeatherSettings = SettingsOf<typeof weather>;
export type FlareSettings = SettingsOf<typeof flare>;
export type AuroraSettings = SettingsOf<typeof aurora>;
export type PassSettings = SettingsOf<typeof passes>;
export const BUILT_IN: readonly Section[] = [alerts, weather, flare, aurora, passes];
