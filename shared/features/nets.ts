import type { Section, SettingsOf } from '../sections.ts';

export const section = { id: 'nets', title: 'Nets', group: 'alerts', fields: [] } as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
