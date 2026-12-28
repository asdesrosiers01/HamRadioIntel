import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'planner', title: 'Path planner', group: 'features',
  fields: [
    { key: 'wspr', type: 'bool', connects: true, label: 'Use WSPR reports', default: false, help: 'When you choose a place, sends the areas around your grid square and that place\'s grid square to wspr.live.' },
    { key: 'threshold', type: 'num', label: 'Call an hour good from', default: 50, min: 10, max: 90, step: 5, unit: '%' },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
