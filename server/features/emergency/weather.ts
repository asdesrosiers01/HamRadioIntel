// Alerts of every level for the station's zones, and the hourly forecast. National Weather Service, United States only.
import { freshJson, holds, parseJson, WRONG_FORM } from '../../cache.ts';
import { section } from '../../config.ts';
import { place, point } from '../../feeds/nws.ts';
import type { WeatherSettings } from '../../../shared/builtin.ts';
import { forecastBlocks, readAlerts, type Card, type Weather } from '../../../shared/emergency.ts';

const why = (e: any) => String(e?.message ?? e).replace(/\.$/, '');
export async function weather(): Promise<Card<Weather>> {
  const zonesTyped = section<WeatherSettings>('weather').zones.trim() !== '';
  const problems: string[] = [];
  const w: Weather = { zones: [], zonesTyped, alerts: null, alertsAt: null, alertsStale: false, blocks: null, forecastAt: null, forecastStale: false, transmitter: '', problems };
  const alerts = async () => {
    const p = await place();
    if (!p.covered) return false;
    w.zones = [...new Set(p.zones)].sort();
    if (!w.zones.length) throw new Error('No zone is known for your station');
    const r = await freshJson('https://api.weather.gov/alerts/active?status=actual&zone=' + w.zones.join(','), { feed: 'NWS alerts for your zones', ttl: 170, timeout: 20000, check: holds('features') });
    Object.assign(w, { alerts: readAlerts(r.data.features, r.stale, Date.now()), alertsAt: r.at, alertsStale: r.stale });
    return true;
  };
  const forecast = async () => {
    const p = await point();
    if (!p) throw new Error('The National Weather Service has none for your location');
    w.transmitter = String(p.nwr?.transmitter ?? '').slice(0, 10);
    const url = String(p.forecastHourly ?? '');
    if (!url.startsWith('https://api.weather.gov/gridpoints/')) throw new Error('The National Weather Service gave no address for it');
    const r = await freshJson(url, { feed: 'NWS hourly forecast', ttl: 1800, timeout: 20000, check: (b) => { const v = parseJson(b)?.properties?.periods; if (!Array.isArray(v) || !v.length || !v.every((x) => x && typeof x === 'object' && x.startTime)) throw new Error(WRONG_FORM); } });
    Object.assign(w, { blocks: forecastBlocks(r.data.properties.periods, Date.now()), forecastAt: r.at, forecastStale: r.stale });
  };
  const [a, f] = await Promise.allSettled([alerts(), forecast()]);
  if (a.status === 'fulfilled' && !a.value) return { state: 'off', at: null, reason: 'Weather alerts cover the United States only.', data: null };
  if (a.status === 'rejected') problems.push('Alerts: ' + why(a.reason));
  if (f.status === 'rejected') problems.push('Forecast: ' + why(f.reason));
  if (!w.alerts && !w.blocks) return { state: 'failed', at: null, reason: problems.join('. '), data: null };
  return { state: w.alerts && w.blocks && !w.alertsStale && !w.forecastStale ? 'ok' : 'old', at: w.alertsAt ?? w.forecastAt, data: w };
}
