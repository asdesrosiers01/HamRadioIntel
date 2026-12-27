// The data in reference/, read once when first needed.
import { readFile } from 'node:fs/promises';
import { entityLookup, parseCty, plainName, type DxccTable } from '../../../shared/cty.ts';
import type { Lookup, Shapes, StateRef } from '../../../shared/needed.ts';

const read = (n: string) => readFile(new URL('../../../reference/' + n, import.meta.url), 'utf8');
export type Reference = Lookup & StateRef & { ctyDate: string; /** The middle of a country. */ centre(dxcc: number): { lat: number; lon: number } | null };

/** Names that spot lists and logging programs use, beside those of cty.dat. */
const ALSO: Record<string, string> = {
  'United States of America': 'K', USA: 'K', Germany: 'DL', 'Federal Republic of Germany': 'DL', 'Republic of Korea': 'HL', 'South Korea': 'HL', 'North Korea': 'P5', Turkey: 'TA',
  'Czechia': 'OK', 'Viet Nam': '3W', Vatican: 'HV', 'Virgin Islands': 'KP2', 'U.S. Virgin Islands': 'KP2', Macedonia: 'Z3', 'South Sudan': 'Z8', Swaziland: '3DA', Eswatini: '3DA',
};
async function load(): Promise<Reference> {
  const [ctyText, dxcc, grids, shapes] = await Promise.all([read('cty.dat'), read('dxcc.json'), read('grid-states.json'), read('us-states.json')]);
  const cty = parseCty(ctyText);
  const table: DxccTable = JSON.parse(dxcc);
  const names = new Map(cty.entities.map((e) => [plainName(e.name), table[e.prefix]?.dxcc]));
  for (const [n, p] of Object.entries(ALSO)) if (table[p]) names.set(plainName(n), table[p].dxcc);
  const centres = new Map(cty.entities.map((e) => [table[e.prefix]?.dxcc, { lat: e.lat, lon: e.lon }]));
  return {
    entityOf: entityLookup(cty, table), byName: (n) => names.get(plainName(n)) ?? null, centre: (n) => centres.get(n) ?? null,
    grids: JSON.parse(grids) as Record<string, string[]>, shapes: JSON.parse(shapes) as Shapes, ctyDate: cty.date,
  };
}
let once: Promise<Reference> | null = null;
export const reference = (): Promise<Reference> => (once ??= load().catch((e) => { once = null; throw new Error('The country data could not be read: ' + e.message); }));
