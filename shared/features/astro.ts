import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'astro', title: 'Moon and meteors', group: 'features',
  note: 'Worked out on this computer. Nothing is downloaded or sent.',
  fields: [
    { key: 'partnerGrid', label: 'Partner grid', type: 'text', default: '', max: 8, help: 'Grid square of the station you want to work' },
    { key: 'moonMinEl', label: 'Lowest useful moon elevation', type: 'num', default: 5, min: 0, max: 45, unit: 'degrees' },
    { key: 'galacticDeg', label: 'Warn of sky noise this close to the Milky Way', type: 'num', default: 15, min: 5, max: 30, unit: 'degrees' },
    { key: 'sunDeg', label: 'Warn when the moon is this close to the sun', type: 'num', default: 15, min: 5, max: 45, unit: 'degrees' },
    { key: 'showerDays', label: 'Show the radiant this close to the peak', type: 'num', default: 3, min: 1, max: 7, unit: 'days' },
    { key: 'upcomingDays', label: 'List meteor showers this far ahead', type: 'num', default: 14, min: 1, max: 60, unit: 'days' },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
