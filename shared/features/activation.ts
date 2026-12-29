import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'activation', title: 'Park activations', group: 'features',
  fields: [
    { key: 'radiusKm', type: 'num', label: 'List parks within', default: 80, min: 5, max: 500, unit: 'km' },
    { key: 'powerW', type: 'num', label: 'Portable power', default: 20, min: 0.1, max: 1500, unit: 'W', help: 'Your portable radio, not your home station.' },
    { key: 'antenna', type: 'choice', label: 'Portable antenna', default: 'wire', options: [['wire', 'Sloping end-fed wire'], ['dipole', 'Dipole at 8 m'], ['vertical', 'Loaded whip with radials']] },
    { key: 'vhf', type: 'choice', label: 'Radio for repeaters', default: 'handheld', options: [['handheld', 'Handheld, 5 W'], ['mobile', 'Mobile, 50 W']] },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
