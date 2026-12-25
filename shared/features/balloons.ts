import type { Section, SettingsOf } from '../sections.ts';

export const section = { id: 'balloons', title: 'Balloons', group: 'alerts', fields: [] } as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
