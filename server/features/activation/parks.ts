// The park list. The operator saves it in a browser and loads the file here; the program never asks pota.app for it,
// because no terms were found that allow a program to.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from '../../core/feature.ts';
import { DATA_DIR, atomicWrite, parsePrivate } from '../../cache.ts';
import { parseParks, type Park } from '../../../shared/activation.ts';

const FILE = path.join(DATA_DIR, 'parks.json');
type Saved = { at: number | null; parks: Park[] };
const NONE: Saved = { at: null, parks: [] };
let held: Promise<Saved> | null = null;

async function read(): Promise<Saved> {
  let body: string;
  try { body = await readFile(FILE, 'utf8'); } catch (e: any) { if (e.code === 'ENOENT') return NONE; held = null; throw new Error('The park list could not be opened (' + e.code + ')'); }
  try {
    const v = parsePrivate(body);
    if (v?.v !== 1 || !Number.isFinite(v.at) || !Array.isArray(v.rows) || !v.rows.length) throw new Error('it is not in the expected form');
    return { at: v.at, parks: v.rows.map(([ref, name, where, lat, lon]: any[]) => {
      if (typeof ref !== 'string' || typeof name !== 'string' || typeof where !== 'string' || !Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('it has a damaged row');
      return { ref, name, where, lat, lon };
    }) };
  } catch (e: any) {
    console.error('The saved park list is damaged, so it is not used: ' + e.message + '. Load the file again.');
    return NONE;
  }
}
export const parkList = () => (held ??= read());

export async function importParks(body: any): Promise<{ at: number; listed: number; skipped: number }> {
  if (typeof body?.csv !== 'string') throw new HttpError(400, 'Choose the park list file');
  let got: ReturnType<typeof parseParks>;
  try { got = parseParks(body.csv); } catch (e: any) { throw new HttpError(400, e.message); }
  const now = Date.now();
  const at = Number.isFinite(body.savedAt) && body.savedAt > 0 && body.savedAt <= now ? body.savedAt : now;
  await atomicWrite(FILE, JSON.stringify({ v: 1, at, skipped: got.skipped, rows: got.parks.map((p) => [p.ref, p.name, p.where, p.lat, p.lon]) }));
  held = Promise.resolve({ at, parks: got.parks });
  return { at, listed: got.parks.length, skipped: got.skipped };
}
