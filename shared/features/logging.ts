import type { Section, SettingsOf } from '../sections.ts';

export const section = { id: 'logging', title: 'Logging programs', group: 'links', fields: [] } as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
