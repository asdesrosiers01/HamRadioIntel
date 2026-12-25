import type { Section, SettingsOf } from '../sections.ts';

export const section = { id: 'astro', title: 'Moon and meteors', group: 'features', fields: [] } as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
