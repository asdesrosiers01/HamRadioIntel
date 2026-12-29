// Which National Weather Service office and zones cover the station.
import type { WeatherSettings } from '../../shared/builtin.ts';
import { fresh, parseJson } from '../cache.ts';
import { publicLocation, section } from '../config.ts';

export type Place = {
  /** false outside National Weather Service coverage. That is not a fault. */
  covered: boolean;
  office: string; forecastZone: string; countyZone: string; state: string;
  /** Every zone that counts as here. */
  zones: string[];
};
const DAY = 86400;
const tail = (u: unknown) => String(u ?? '').split('/').pop() ?? '';

/** What the service says about the rounded location, or null where it does not cover it. */
export async function point(): Promise<any | null> {
  const p = publicLocation();
  const url = 'https://api.weather.gov/points/' + p.lat + ',' + p.lon;
  const o = { feed: 'NWS location', accept: [404], check: (b: string) => { if (!parseJson(b).properties?.forecastZone) throw new Error('The reply named no zone'); } };
  let r = await fresh(url, { ...o, ttl: 30 * DAY });
  // "Not covered" can also be a passing fault of the service, so that answer is kept for a day only.
  if (r.status === 404 && Date.now() - r.at > DAY * 1000) r = await fresh(url, { ...o, ttl: DAY });
  return r.status === 404 ? null : parseJson(r.body).properties;
}
async function lookUp(): Promise<Place> {
  const v = await point();
  if (!v) return { covered: false, office: '', forecastZone: '', countyZone: '', state: '', zones: [] };
  const forecastZone = tail(v.forecastZone);
  const countyZone = tail(v.county);
  return { covered: true, office: String(v.cwa ?? v.gridId ?? ''), forecastZone, countyZone, state: String(v.relativeLocation?.properties?.state ?? forecastZone.slice(0, 2)), zones: [forecastZone, countyZone].filter(Boolean) };
}

/**
 * Asks the service at most once in 30 days, and only when something needs it. It receives the rounded
 * location. Office and zones typed under Setup, Severe weather replace what it says; with both typed
 * nothing is asked. Throws when the answer cannot be had.
 */
export async function place(): Promise<Place> {
  const s = section<WeatherSettings>('weather');
  const typed = s.zones.split(',').map((z) => z.trim()).filter(Boolean);
  const own = typed.length ? { forecastZone: typed.find((z) => z[2] === 'Z') ?? '', countyZone: typed.find((z) => z[2] === 'C') ?? '', state: typed[0].slice(0, 2), zones: typed } : {};
  if (typed.length && s.office) return { covered: true, office: s.office, ...own } as Place;
  const found = await lookUp();
  return { ...found, ...own, covered: found.covered || typed.length > 0, office: s.office || found.office };
}
/** Only the zones. Typed zones need no request. */
export async function myZones(): Promise<{ covered: boolean; zones: string[] }> {
  const typed = section<WeatherSettings>('weather').zones.split(',').map((z) => z.trim()).filter(Boolean);
  return typed.length ? { covered: true, zones: typed } : place();
}
