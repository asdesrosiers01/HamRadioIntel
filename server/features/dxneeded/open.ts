// Is the band open between this station and that one? Heard here beats heard nearby, which beats a prediction.
import { distanceKm, type LatLon } from '../../../shared/geo.ts';
import { senderOf, type NeededItem, type Open } from '../../../shared/needed.ts';
import type { Settings } from '../../../shared/features/dxneeded.ts';
import { bandOf } from '../../../shared/bands.ts';
import type { Spot } from '../../feeds/spots.ts';
import type { Decode } from '../../links/wsjtx.ts';

export const LOCAL_KM = 150;
const HEARD_MS = 15 * 60000;
export type OpenInput = {
  here: LatLon; now: number; settings: Pick<Settings, 'minChance' | 'modelBands' | 'nearbyMinutes' | 'nearbyKm'>;
  decodes: readonly Pick<Decode, 'time' | 'call' | 'message' | 'mhz'>[];
  /** PSK Reporter and WSPR reports that begin or end near here. */
  reports: readonly Pick<Spot, 'time' | 'band' | 'txLat' | 'txLon' | 'rxLat' | 'rxLon'>[];
  /** Both report sources failed, so finding no report proves nothing. */
  reportsFailed: boolean;
  path(target: LatLon, mhz: number, mode?: string): Promise<{ chance: number; basisOk: boolean }>;
};
const ago = (t: number, now: number) => { const m = Math.max(0, Math.round((now - t) / 60000)); return m < 1 ? 'just now' : m + ' min ago'; };

export async function openFor(i: Pick<NeededItem, 'call' | 'band' | 'mhz' | 'mode' | 'lat' | 'lon'>, o: OpenInput): Promise<Open> {
  const age = (t: number, most: number) => o.now - t <= most && t - o.now < 5 * 60000;
  const heard = o.decodes.filter((d) => age(d.time, HEARD_MS) && (d.call ?? senderOf(d.message))?.toUpperCase() === i.call && (d.mhz === null || bandOf(d.mhz)?.id === i.band)).map((d) => d.time);
  if (heard.length) return { state: 'here', text: 'Open: heard here ' + ago(Math.max(...heard), o.now) };
  if (i.lat === null || i.lon === null) return { state: 'unknown', text: 'Not known: no position for this station' };
  const target = { lat: i.lat, lon: i.lon };
  const far = distanceKm(o.here, target);
  let last = 0;
  for (const r of o.reports) {
    if (r.band !== i.band || r.time <= last || !age(r.time, o.settings.nearbyMinutes * 60000)) continue;
    const tx = { lat: r.txLat, lon: r.txLon };
    const rx = { lat: r.rxLat, lon: r.rxLon };
    // Two stations in this area hearing each other say nothing about a target far away, so the report must span half the way.
    const links = (a: LatLon, b: LatLon) => distanceKm(o.here, a) <= LOCAL_KM && distanceKm(b, target) <= o.settings.nearbyKm && distanceKm(a, b) >= far / 2;
    if (links(tx, rx) || links(rx, tx)) last = r.time;
  }
  if (last) return { state: 'nearby', text: 'Open: heard nearby ' + ago(last, o.now) };
  const none = o.reportsFailed ? 'reports could not be read' : 'no reports nearby';
  if (!(o.settings.modelBands as string[]).includes(i.band)) return { state: 'unknown', text: 'Not known: ' + none + ', and predictions are not used on ' + i.band };
  const p = await o.path(target, i.mhz, i.mode || undefined).catch(() => null);
  if (!p || !p.basisOk || !Number.isFinite(p.chance)) return { state: 'unknown', text: 'Not known: ' + none + ', and there is too little data to predict' };
  return p.chance >= o.settings.minChance ? { state: 'predicted', text: 'Open: predicted, ' + p.chance + '% chance' } : { state: 'no', text: 'Probably closed: ' + none + ', predicted ' + p.chance + '% chance' };
}
