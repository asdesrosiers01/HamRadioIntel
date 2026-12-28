import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'reach', title: 'Repeater reach', group: 'features',
  fields: [
    { key: 'radiusKm', type: 'num', label: 'Look for repeaters within', default: 80, min: 10, max: 100, unit: 'km' },
    { key: 'surroundings', type: 'choice', label: 'What surrounds your antenna', default: 'suburban', options: [['open', 'Open ground'], ['suburban', 'Houses and gardens'], ['trees', 'Trees, or a town'], ['city', 'Dense city']], help: 'Trees or houses taller than your antenna weaken the signal.' },
    { key: 'showOff', type: 'bool', label: 'Show repeaters listed as off the air', default: false },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
