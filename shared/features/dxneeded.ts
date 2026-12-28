import type { Section, SettingsOf } from '../sections.ts';
import { ALL_BANDS, HF_BANDS } from '../bands.ts';

const HF = HF_BANDS.map((b) => [b.id, b.id] as const);
const ALL = ALL_BANDS.map((b) => [b.id, b.id] as const);
export const section = {
  id: 'dxneeded', title: 'Needed DX', group: 'alerts',
  note: 'Import your log first. A station alerts only if the band seems open for you.',
  fields: [
    { key: 'alertOn', type: 'bool', label: 'Alert for needed stations', default: true },
    { key: 'kinds', type: 'many', label: 'Alert for a new', default: ['country', 'state', 'grid'], options: [['country', 'Country'], ['state', 'US state'], ['grid', 'Grid']] },
    { key: 'basis', type: 'choice', label: 'Needed until', default: 'worked', options: [['worked', 'Worked'], ['confirmed', 'Confirmed by LoTW, card or credit']] },
    { key: 'gridBands', type: 'many', label: 'Bands for grid alerts', default: ['6m', '2m', '1.25m', '70cm', '33cm'], options: ALL, help: 'HF grids are listed but do not alert, because most are new to most logs.' },
    { key: 'minChance', type: 'num', label: 'Lowest predicted chance', default: 20, min: 1, max: 99, unit: '%', help: 'The chance that one average station there would copy you. Even good paths often stay under 50%.' },
    { key: 'modelBands', type: 'many', label: 'Bands where a prediction is enough', default: ['80m', '40m', '30m', '20m', '17m'], options: HF, help: 'Predictions have shown little skill on the other bands.' },
    { key: 'nearbyMinutes', type: 'num', label: 'Reports count as recent for', default: 30, min: 5, max: 120, unit: 'min' },
    { key: 'nearbyKm', type: 'num', label: 'Reports count as near the station within', default: 1000, min: 100, max: 3000, unit: 'km' },
    { key: 'maxSpotMinutes', type: 'num', label: 'Oldest spot that alerts', default: 15, min: 1, max: 120, unit: 'min' },
    { key: 'repeatHours', type: 'num', label: 'Same need stays silent for', default: 12, min: 1, max: 168, unit: 'h' },
    { key: 'maxPerHour', type: 'num', label: 'Most alerts in an hour', default: 4, min: 1, max: 60 },
    { key: 'licenceOnly', type: 'bool', label: 'Alert only inside my licence segments', default: true, help: 'Works once you have chosen your licence class.' },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];
