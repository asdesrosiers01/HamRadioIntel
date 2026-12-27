import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'privileges', title: 'Tuning', group: 'links',
  note: 'Limits only what this map tunes. You are responsible for where you transmit. Split, the second VFO and the tuning knob are not checked. FCC rules, ITU Region 2 only.',
  fields: [
    { key: 'licence', type: 'choice', default: 'none', label: 'US licence class for tuning', options: [['none', 'Not chosen'], ['technician', 'Technician'], ['general', 'General'], ['advanced', 'Advanced'], ['extra', 'Amateur Extra']] },
    { key: 'extraMarginHz', type: 'num', default: 0, min: 0, max: 10000, label: 'Extra distance from band edges (Hz)' },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
