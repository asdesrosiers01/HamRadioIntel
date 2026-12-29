import { json, listWith, memo } from '../cache.ts';
const GROUPS: Record<string, string> = { amateur: 'amateur', stations: 'stations', starlink: 'starlink', weather: 'weather' };
/** Orbital elements. CelesTrak publishes every two hours and blocks clients that ask more often. */
export const elements = async (group: string) => {
  const g = Object.hasOwn(GROUPS, group) ? GROUPS[group] : null;
  if (!g) return null;
  return json<any[]>('https://celestrak.org/NORAD/elements/gp.php?GROUP=' + g + '&FORMAT=json', { feed: 'CelesTrak ' + g, ttl: 2.1 * 3600, timeout: 60000, check: listWith(['OBJECT_NAME', 'NORAD_CAT_ID'], 1) });
};
export const transmitters = () => memo('tx', 3600, async () => {
  const r = await json<any[]>('https://db.satnogs.org/api/transmitters/?format=json&service=Amateur&status=active', { feed: 'SatNOGS transmitters', ttl: 86400, timeout: 60000, check: listWith(['norad_cat_id'], 1) });
  const out: Record<number, { d: string; up: number | null; down: number | null; mode: string }[]> = {};
  for (const t of r) (out[t.norad_cat_id] ??= []).push({ d: t.description, up: t.uplink_low, down: t.downlink_low, mode: t.mode ?? '' });
  return out;
});
