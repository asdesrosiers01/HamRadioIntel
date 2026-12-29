import type { NetState } from '../net.ts';
import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'offline', title: 'Offline', group: 'features',
  note: 'When a source cannot be reached, its last copy is shown with its age.',
  fields: [
    { key: 'hideOld', type: 'bool', label: 'Hide data that is too old to be useful', default: true, help: 'Aircraft after 6 minutes, spots after 1 hour, orbits after 7 days. The full list is in docs/offline.md.' },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];

/** The reply of GET offline, and the data of the live event with that name. */
export type OfflineState = { net: NetState; packs: Pack[]; job: Job | null };
/** A saved map area. lat and lon are rounded to 0.1 degree. */
export type Pack = {
  id: string; name: string; lat: number; lon: number; radiusKm: number;
  /** The most detailed zoom that was saved whole, and the one that was planned. */
  maxZoom: number; planZoom: number;
  /** The edition of the map, a date. */
  version: string;
  tiles: number;
  /** Bytes received for it. */
  bytes: number;
  savedAt: number;
};
export type Job = { name: string; state: 'running' | 'failed' | 'done'; done: number; planned: number; bytes: number; zoom: number; error?: string; /** Why less was saved than planned. */ note?: string };
export const MAX_PACKS = 4;
