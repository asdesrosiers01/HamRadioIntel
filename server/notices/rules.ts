// The alert rules that ship with the program: severe weather, solar flares, aurora and satellite passes.
import { altitudeDeg, subsolar, wrapLon, type LatLon } from '../../shared/geo.ts';
import type { AuroraSettings, FlareSettings, PassSettings, WeatherSettings } from '../../shared/builtin.ts';
import { KINDS, type Finding, type Rule, type Verdict } from '../../shared/notices.ts';
import { compass, passes, toSat, type Pass, type Sat } from '../../shared/orbits.ts';
import { section, station } from '../config.ts';
import { myZones } from '../feeds/nws.ts';
import { elements } from '../feeds/sats.ts';
import { aurora, flareClass, kIndex, xray } from '../feeds/space.ts';
import { nwsFeed, type NwsAlert } from '../feeds/world.ts';

const MIN = 60000;
const HOUR = 60 * MIN;
const hm = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const utcHm = (t: number) => new Date(t).toISOString().slice(11, 16) + ' UTC';
const minutesOld = (at: number, now: number) => (at ? 'data is ' + Math.round((now - at) / MIN) + ' minutes old' : 'the age of the data is not known');

// --- Severe weather ---------------------------------------------------------------------------------
function insideRing(p: LatLon, ring: [number, number][]): boolean {
  let inside = false;
  // Longitudes are taken relative to the point, so a shape across the date line still works.
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi, xj, yj] = [wrapLon(ring[i][0] - p.lon), ring[i][1], wrapLon(ring[j][0] - p.lon), ring[j][1]];
    if (yi > p.lat !== yj > p.lat && 0 < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/** Is the point in a GeoJSON polygon, multipolygon or collection? */
export function inside(p: LatLon, g: any): boolean {
  if (!g) return false;
  if (g.type === 'GeometryCollection') return (g.geometries ?? []).some((x: any) => inside(p, x));
  const polygons = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  return polygons.some((poly: any) => insideRing(p, poly[0]) && !poly.slice(1).some((hole: any) => insideRing(p, hole)));
}

/** office.phenomenon.significance.number of the first event that has not been cancelled, or null. */
export function vtecKey(vtec: readonly string[]): { key: string | null; over: boolean } {
  const all = vtec.flatMap((v) => { const m = /\/[OTEX]\.([A-Z]{3})\.([A-Z]{4})\.([A-Z]{2})\.([A-Z])\.(\d{4})\./.exec(v); return m ? [m] : []; });
  const live = all.find((m) => !['CAN', 'EXP', 'UPG'].includes(m[1]));
  return { key: live ? live.slice(2, 6).join('.') : null, over: all.length > 0 && !live };
}
const SEVERITY: Record<string, number> = { Severe: 1, Extreme: 2 };

/** Long lists of counties bury the message, and `why` already says that the station is concerned. */
const shortArea = (area: string) => (area.length <= 80 ? area : area.split(';').length + ' areas, including yours.');

export function weatherFindings(alerts: readonly NwsAlert[], here: LatLon, zones: readonly string[], minSeverity: 'Severe' | 'Extreme', now: number): Finding[] {
  const out = new Map<string, Finding>();
  for (const a of alerts) {
    const rank = SEVERITY[a.severity] ?? 0;
    const { key: event, over } = vtecKey(a.vtec);
    if (rank < SEVERITY[minSeverity] || over) continue;
    const shape = inside(here, a.geometry);
    const zone = a.ugc.find((z) => zones.includes(z));
    if (!shape && !zone) continue;
    const key = event ?? a.id;
    if ((out.get(key)?.rank ?? 0) > rank || (out.get(key)?.rank === rank && !shape)) continue;
    const ends = Date.parse(a.expires);
    out.set(key, {
      key, rank, level: 'urgent', title: a.event, body: [a.headline, shortArea(a.area)].filter(Boolean).join('\n'),
      why: shape ? 'Your station is inside the marked area.' : a.geometry ? 'Your zone ' + zone + ' is named, but your station is outside the marked area.' : 'Your zone ' + zone + ' is named in this alert.',
      source: 'National Weather Service', observedAt: Date.parse(a.sent) || now, expiresAt: Number.isFinite(ends) ? ends : now + 6 * HOUR,
    });
  }
  return [...out.values()];
}

const weather: Rule = {
  kind: 'weather', name: KINDS.weather.name, everySec: 180,
  on: () => section<WeatherSettings>('weather').on,
  clearMinutes: () => 10,
  async check(now): Promise<Verdict> {
    const [feed, zones] = await Promise.all([nwsFeed(), myZones().then((z) => ({ ...z, error: '' }), (e) => ({ covered: true, zones: [] as string[], error: String(e.message) }))]);
    if (now - feed.at > 15 * MIN) return { state: 'unknown', reason: 'National Weather Service: ' + minutesOld(feed.at, now) };
    if (!zones.covered) return { state: 'off', reason: 'Outside National Weather Service coverage' };
    const s = station();
    const findings = weatherFindings(feed.alerts, s, zones.zones, section<WeatherSettings>('weather').minSeverity, now);
    // Without zones, an alert named by zone only would be missed, so finding nothing proves nothing.
    if (zones.error && !findings.length) return { state: 'unknown', reason: zones.error };
    return { state: 'ok', findings };
  },
};

// --- Solar flares -----------------------------------------------------------------------------------
const FLUX = { M1: 1e-5, M5: 5e-5, X1: 1e-4, X10: 1e-3 } as const;
/** The flare under way, if any: it lasts until the flux has stayed below half the limit for 30 minutes. */
export function currentFlare(rows: readonly { t: number; flux: number }[], limit: number): { start: number; peak: number; peakAt: number } | null {
  let f: { start: number; peak: number; peakAt: number } | null = null;
  let low: number | null = null;
  for (const { t, flux } of rows) {
    if (flux >= limit && !f) f = { start: t, peak: flux, peakAt: t };
    if (!f) continue;
    if (flux > f.peak) { f.peak = flux; f.peakAt = t; }
    if (flux >= limit / 2) low = null; else low ??= t;
    if (low !== null && t - low >= 30 * MIN) { f = null; low = null; }
  }
  return f;
}
const flare: Rule = {
  kind: 'flare', name: KINDS.flare.name, everySec: 120,
  on: () => section<FlareSettings>('flare').on,
  // currentFlare already waits 30 minutes.
  clearMinutes: () => 0,
  async check(now): Promise<Verdict> {
    const s = section<FlareSettings>('flare');
    const { rows } = await xray();
    const last = rows.at(-1)?.t ?? 0;
    if (now - last > 15 * MIN) return { state: 'unknown', reason: 'GOES X-ray: ' + minutesOld(last, now) };
    const f = currentFlare(rows, FLUX[s.minClass]);
    if (!f || (s.daylightOnly && altitudeDeg(station(), subsolar(now)) <= 0)) return { state: 'ok', findings: [] };
    const name = flareClass(f.peak);
    return { state: 'ok', findings: [{
      key: 'flare', rank: f.peak >= FLUX.X10 ? 3 : f.peak >= FLUX.X1 ? 2 : 1, level: 'notice', title: 'Solar flare ' + name,
      body: 'Peak ' + name + ' at ' + utcHm(f.peakAt) + '. HF signals may fade or vanish on the sunlit side of the Earth, lowest bands first.',
      why: 'X-ray flux reached your limit of ' + s.minClass + '.', source: 'NOAA GOES', observedAt: f.peakAt, expiresAt: now + HOUR,
    }] };
  },
};

// --- Aurora -----------------------------------------------------------------------------------------
const auroraRule: Rule = {
  kind: 'aurora', name: KINDS.aurora.name, everySec: 300,
  on: () => section<AuroraSettings>('aurora').on,
  clearMinutes: () => 180,
  async check(now): Promise<Verdict> {
    const s = section<AuroraSettings>('aurora');
    const [k, o] = await Promise.all([kIndex().catch(() => null), aurora().catch(() => null)]);
    const row = k?.rows.at(-1);
    // Each Kp value covers three hours, so its age is judged by when the list was fetched.
    const kp = k && row && now - k.at <= HOUR && now - row.t <= 9 * HOUR ? row.Kp : null;
    const forecast = o ? Date.parse(o.forecast) : NaN;
    const over = o && now - forecast <= HOUR ? o.at(station().lat, station().lon) : null;
    const why = [kp !== null && kp >= s.kp && 'Kp reached your limit of ' + s.kp, over !== null && over >= s.overheadPct && 'the chance overhead reached your limit of ' + s.overheadPct + '%'].filter(Boolean).join(', and ');
    if (!why) {
      // Either source can start an alert alone, but only both together can say that there is no aurora.
      const missing = [kp === null && 'NOAA Kp', over === null && 'NOAA aurora forecast'].filter(Boolean);
      return missing.length ? { state: 'unknown', reason: missing.join(' and ') + ' missing or too old' } : { state: 'ok', findings: [] };
    }
    return { state: 'ok', findings: [{
      key: 'aurora', rank: 1, level: 'notice', title: 'Aurora possible' + (kp !== null ? ', Kp ' + Math.round(kp * 10) / 10 : ''),
      body: [over !== null && over + '% chance overhead at your station.', 'VHF aurora contacts may be possible. HF paths near the poles may fail.'].filter(Boolean).join(' '),
      why: why[0].toUpperCase() + why.slice(1) + '.', source: 'NOAA SWPC', observedAt: Math.max(kp !== null ? k!.at : 0, over !== null ? forecast : 0), expiresAt: now + 3 * HOUR,
    }] };
  },
};

// --- Satellite passes -------------------------------------------------------------------------------
const ORBIT_WARN = 3 * 24 * HOUR;
const ORBIT_LIMIT = 14 * 24 * HOUR;
let plan: { key: string; at: number; list: Pass[] } = { key: '', at: 0, list: [] };
/** The day's passes. Worked out once an hour, a satellite at a time, so the server stays responsive. */
async function planned(sats: Sat[], here: LatLon, minEl: number, now: number, signal: AbortSignal): Promise<Pass[]> {
  const key = JSON.stringify([here.lat, here.lon, minEl, sats.map((s) => [s.id, s.epoch])]);
  if (plan.key === key && now >= plan.at && now - plan.at < HOUR) return plan.list;
  const list: Pass[] = [];
  for (const s of sats) {
    signal.throwIfAborted();
    list.push(...passes(s, here, now, 24, minEl));
    await new Promise((r) => setImmediate(r));
  }
  plan = { key, at: now, list };
  return list;
}
/** New orbits move a peak by seconds, which must not turn one pass into two. Holds the peaks of a day either way for each satellite. */
const peaks = new Map<number, number[]>();
export function passKey(satellite: number, at: number): string {
  const known = (peaks.get(satellite) ?? []).filter((p) => Math.abs(p - at) < 24 * HOUR);
  let peak = known.find((p) => Math.abs(p - at) < 10 * MIN);
  if (peak === undefined) known.push(peak = at);
  peaks.set(satellite, known);
  return satellite + ':' + Math.round(peak / (10 * MIN));
}
const satellite: Rule = {
  kind: 'satellite', name: KINDS.satellite.name, everySec: 60,
  on: () => section<PassSettings>('passes').on,
  clearMinutes: () => 5,
  async check(now, signal): Promise<Verdict> {
    const st = station();
    const { satellites, minElevation, leadMinutes } = st.notify;
    if (!satellites.length) return { state: 'off', reason: 'No satellites chosen in the Sky tab' };
    const groups = await Promise.all([elements('amateur'), elements('stations')]);
    const all = [...new Map(groups.flatMap((g) => g ?? []).filter((o) => satellites.includes(o.OBJECT_NAME)).map((o) => [o.NORAD_CAT_ID, toSat(o)])).values()];
    const usable = all.filter((s) => now - s.epoch < ORBIT_LIMIT);
    if (!usable.length) return { state: 'unknown', reason: all.length ? 'The orbits of your satellites are over 14 days old' : 'No orbits were found for your satellites' };
    const findings = (await planned(usable, st, minElevation, now, signal)).filter((p) => p.start - now <= leadMinutes * MIN && p.end > now).map((p): Finding => {
      const old = now - p.sat.epoch > ORBIT_WARN;
      return {
        key: passKey(p.sat.id, p.peak), rank: 1, level: 'notice', title: p.sat.name + (p.start > now ? ' rises at ' + hm(p.start) : ' is up now'),
        body: 'From the ' + compass(p.azStart) + ', peak ' + Math.round(p.maxEl) + '° at ' + hm(p.peak) + ', sets ' + compass(p.azEnd) + ' at ' + hm(p.end) + '.' + (old ? ' The orbit is ' + Math.round((now - p.sat.epoch) / (24 * HOUR)) + ' days old, so times may be off.' : ''),
        why: 'You follow this satellite.', source: 'CelesTrak orbits', observedAt: p.sat.epoch, expiresAt: p.end,
      };
    });
    return { state: 'ok', findings };
  },
};

export const BUILT_IN_RULES: readonly Rule[] = [weather, flare, auroraRule, satellite];
