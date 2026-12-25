import { toSat, type Sat } from '../shared/orbits.ts';
import { api } from './store.ts';

export * from '../shared/orbits.ts';
/** CelesTrak publishes new orbits about every two hours. */
export const ORBITS_MS = 2 * 3600000;
const loaded = new Map<string, { at: number; sats: Promise<Sat[]> }>();
export function loadSats(group: string): Promise<Sat[]> {
  const hit = loaded.get(group);
  if (hit && Date.now() - hit.at < ORBITS_MS) return hit.sats;
  const next = api<any[]>('sats/' + group).then((r) => r.map(toSat));
  // If a refresh fails, keep the orbits already here and try again in five minutes.
  const sats = hit ? next.catch(() => { loaded.set(group, { at: Date.now() - ORBITS_MS + 300000, sats: hit.sats }); return hit.sats; }) : next;
  loaded.set(group, { at: Date.now(), sats });
  if (!hit) sats.catch(() => loaded.delete(group));
  return sats;
}
