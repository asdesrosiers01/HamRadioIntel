import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'emergency', title: 'Emergency view', group: 'features',
  note: 'While the emergency view is open, the National Weather Service gets your location rounded to 0.1 degree and your zones. Terrain squares come from AWS.',
  fields: [
    { key: 'band', type: 'choice', label: 'Simplex band', default: '2m', options: [['2m', '2 m'], ['70cm', '70 cm']] },
    { key: 'field', type: 'choice', label: 'The other station uses', default: 'handheld', options: [['handheld', 'A handheld, 5 W'], ['mobile', 'A mobile, 50 W']] },
    { key: 'outageUrl', type: 'text', label: 'Outage map of your power company', default: '', max: 300, pattern: '(?:https://[^\\s"\'<>]+)?', help: 'An address that starts with https://. It opens only when you press the link.' },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
