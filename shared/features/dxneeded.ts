import type { Section, SettingsOf } from '../sections.ts';

export const section = { id: 'dxneeded', title: 'Needed DX', group: 'alerts', fields: [] } as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
