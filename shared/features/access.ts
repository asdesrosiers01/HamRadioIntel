import type { Section, SettingsOf } from '../sections.ts';

export const section = { id: 'access', title: 'Access', group: 'access', fields: [] } as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
