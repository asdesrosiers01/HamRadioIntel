import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'access', title: 'Login time limits', group: 'access', note: 'Used only when a password is set.',
  fields: [
    { key: 'sessionDays', label: 'Log in again after', type: 'num', default: 30, min: 1, max: 30, unit: 'days' },
    { key: 'idleDays', label: 'Log out a browser not used for', type: 'num', default: 7, min: 1, max: 30, unit: 'days' },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
