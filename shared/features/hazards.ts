import type { Section, SettingsOf } from '../sections.ts';

export const section = { id: 'hazards', title: 'Lightning, smoke and fire', group: 'alerts', fields: [] } as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
