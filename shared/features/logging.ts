import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'logging', title: 'Logging programs', group: 'links',
  note: 'Contacts you log in these programs are added to your log here. Nothing in them is changed. WSJT-X and JTDX are under Station.',
  fields: [
    { key: 'n1mmOn', type: 'bool', label: 'N1MM Logger+', default: false, connects: true, help: 'N1MM: Config, Configure Ports, Broadcast Data. Tick Contacts and enter 127.0.0.1:12060.' },
    { key: 'n1mmPort', type: 'num', label: 'N1MM UDP port', default: 12060, min: 1, max: 65535, step: 1 },
    { key: 'n3fjpOn', type: 'bool', label: 'N3FJP', default: false, connects: true, help: 'N3FJP: Settings, Application Program Interface, tick TCP API Enabled. Port 1100.' },
    { key: 'n3fjpHost', type: 'text', label: 'N3FJP address', default: '127.0.0.1', max: 100, pattern: '[A-Za-z0-9.:-]+' },
    { key: 'n3fjpPort', type: 'num', label: 'N3FJP port', default: 1100, min: 1, max: 65535, step: 1 },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
/** One logging link that is on, as GET /api/logging gives it. */
export type Received = {
  name: string;
  /** Contacts since the link started. */
  count: number;
  last: { call: string; band: string; mode: string; time: number } | null;
  /** Messages that could not be read. */
  ignored: number;
  error: string;
};
export const sections: readonly Section[] = [section];
