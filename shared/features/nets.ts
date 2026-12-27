import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'nets', title: 'Nets', group: 'alerts',
  note: 'Enter your nets under the Nets tab.',
  fields: [
    { key: 'reminders', label: 'Remind me before my nets', type: 'bool', default: true },
    { key: 'leadMinutes', label: 'Remind before the start', type: 'num', default: 10, min: 0, max: 120, unit: 'minutes' },
    { key: 'spotterOn', label: 'Show the spotter outlook (US only)', help: 'Sends your rounded location to the National Weather Service once, to find your office.', type: 'bool', default: false, connects: true },
    { key: 'spotterAlert', label: 'Alert when spotters may be needed', help: 'Works only with the spotter outlook on.', type: 'bool', default: false },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
