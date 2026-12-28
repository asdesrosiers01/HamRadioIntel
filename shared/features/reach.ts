import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'reach', title: 'Repeater reach', group: 'features',
  fields: [
    { key: 'radiusKm', type: 'num', label: 'Look for repeaters within', default: 80, min: 10, max: 100, unit: 'km' },
    { key: 'surroundings', type: 'choice', label: 'What surrounds your antenna', default: 'suburban', options: [['open', 'Open ground'], ['suburban', 'Houses and gardens'], ['trees', 'Trees, or a town'], ['city', 'Dense city']], help: 'Trees or houses taller than your antenna weaken the signal.' },
    { key: 'showOff', type: 'bool', label: 'Show repeaters listed as off the air', default: false },
  ],
} as const satisfies Section;
/** Used by the coverage map as well. */
export const building = {
  id: 'reach-building', title: 'Building beside your VHF antenna', group: 'features',
  note: 'For a house or other building that stands in the way in some directions. It counts in the coverage map and in repeater reach.',
  fields: [
    { key: 'on', type: 'bool', label: 'A building stands near the antenna', default: false },
    { key: 'bearing', type: 'num', label: 'Direction from the antenna to the building', default: 0, min: 0, max: 360, unit: '° true' },
    { key: 'distanceM', type: 'num', label: 'Distance from the antenna to the middle of the building', default: 10, min: 1, max: 500, unit: 'm' },
    { key: 'widthM', type: 'num', label: 'Width across that direction', default: 12, min: 1, max: 200, unit: 'm' },
    { key: 'heightM', type: 'num', label: 'Top of the building above the ground at the mast', default: 8, min: 1, max: 200, unit: 'm', help: 'Use the ridge of the roof. An antenna just above the ridge still loses a few dB.' },
    { key: 'walls', type: 'choice', label: 'Walls', default: 'wood', options: [['wood', 'Wood or brick'], ['metal', 'Metal or foil-lined']] },
  ],
} as const satisfies Section;
export type BuildingSettings = SettingsOf<typeof building>;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section, building];
