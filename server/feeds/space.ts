// Solar, geomagnetic and ionospheric feeds.
import { XMLParser } from 'fast-xml-parser';
import { cached, freshJson, holds, isList, json, matches as has, memo } from '../cache.ts';
import type { Grid } from '../../shared/types.ts';
import type { Ionosphere, Sounding } from '../../shared/propagation.ts';
import { clamp } from '../../shared/geo.ts';

const SWPC = 'https://services.swpc.noaa.gov/';
const last = <T>(a: T[]): T | undefined => a?.[a.length - 1];
const settle = async <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
const utc = (s: string) => Date.parse(/Z$/.test(s) ? s : s.replace(' ', 'T') + 'Z');

export function flareClass(flux: number): string {
  if (!(flux > 0)) return '-';
  const l = clamp(Math.floor(Math.log10(flux)), -8, -4);
  return 'ABCMX'[l + 8] + (flux / 10 ** l).toFixed(1);
}

export async function hamqsl() {
  const { body: xml, at } = await cached('https://www.hamqsl.com/solarxml.php', { feed: 'N0NBH / hamqsl.com', ttl: 3600, check: has(/<solardata/) });
  const d = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', textNodeName: 'v' }).parse(xml).solar.solardata;
  const list = (x: any): any[] => (Array.isArray(x) ? x : x ? [x] : []);
  return {
    at,
    updated: String(d.updated ?? '').trim(),
    sunspots: Number(d.sunspots), aIndex: Number(d.aindex), noise: String(d.signalnoise ?? ''), geomag: String(d.geomagfield ?? ''),
    hf: list(d.calculatedconditions?.band).map((b) => ({ band: b.name, time: b.time, condition: b.v })),
    vhf: list(d.calculatedvhfconditions?.phenomenon).map((b) => ({ name: b.name, location: b.location, condition: b.v })),
  };
}

/** Planetary K index, one row for each three hours. */
export async function kIndex(): Promise<{ rows: { t: number; Kp: number }[]; at: number; stale: boolean }> {
  const r = await freshJson<any[]>(SWPC + 'products/noaa-planetary-k-index.json', { feed: 'NOAA Kp', ttl: 300, check: (b) => { has(/"Kp"/)(b); isList(b); } });
  return { rows: r.data.filter((k) => Number.isFinite(k.Kp)).map((k) => ({ t: utc(k.time_tag), Kp: k.Kp })), at: r.at, stale: r.stale };
}
/** GOES long-wave X-ray flux for the last six hours, oldest first. */
export async function xray(): Promise<{ rows: { t: number; flux: number }[]; at: number; stale: boolean }> {
  const r = await freshJson<any[]>(SWPC + 'json/goes/primary/xrays-6-hour.json', { feed: 'GOES X-ray', ttl: 120, check: (b) => { has(/"flux"/)(b); isList(b); } });
  return { rows: r.data.filter((x) => x.energy === '0.1-0.8nm' && x.flux > 0).map((x) => ({ t: utc(x.time_tag), flux: x.flux })), at: r.at, stale: r.stale };
}

export const solar = () => memo('solar', 60, async () => {
  const [k, scales, flux, wind, mag, goes, alerts, ham] = await Promise.all([
    settle(kIndex()),
    settle(json(SWPC + 'products/noaa-scales.json', { feed: 'NOAA scales', ttl: 300 })),
    settle(freshJson<any[]>(SWPC + 'products/summary/10cm-flux.json', { feed: 'NOAA 10.7 cm flux', ttl: 1800, check: isList })),
    settle(json<any[]>(SWPC + 'products/summary/solar-wind-speed.json', { feed: 'NOAA solar wind', ttl: 120, check: isList })),
    settle(json<any[]>(SWPC + 'products/summary/solar-wind-mag-field.json', { feed: 'NOAA IMF', ttl: 120, check: isList })),
    settle(xray()),
    settle(json<any[]>(SWPC + 'products/alerts.json', { feed: 'NOAA alerts', ttl: 300, check: isList })),
    settle(hamqsl()),
  ]);
  const kp = k?.rows;
  const long = goes?.rows ?? [];
  const sfi = last(flux?.data ?? [])?.flux ?? null;
  return {
    sfi,
    /** When the solar flux, or failing that the sunspot number, was last fetched. */
    solarAt: sfi ? flux!.at : Number.isFinite(ham?.sunspots) ? ham!.at : null,
    ssn: Number.isFinite(ham?.sunspots) ? ham!.sunspots : null,
    kp: last(kp ?? [])?.Kp ?? null,
    /** When the Kp list was last fetched. */
    kpAt: k?.at ?? null,
    kpHistory: (kp ?? []).slice(-24).map((r) => ({ t: r.t, kp: r.Kp })),
    aIndex: Number.isFinite(ham?.aIndex) ? ham!.aIndex : null,
    windKms: last(wind ?? [])?.proton_speed ?? null,
    bz: last(mag ?? [])?.bz_gsm ?? null,
    bt: last(mag ?? [])?.bt ?? null,
    xrayClass: long.length ? flareClass(last(long)!.flux) : null,
    xray: long.filter((_, i) => i % 3 === 0),
    scales: scales ? ['0', '1', '2', '3'].map((k) => ({ day: scales[k]?.DateStamp, R: scales[k]?.R, S: scales[k]?.S, G: scales[k]?.G })) : null,
    alerts: (alerts ?? []).slice(0, 12).map((a) => ({
      time: utc(String(a.issue_datetime)),
      title: /^(?:ALERT|WARNING|WATCH|SUMMARY|EXTENDED WARNING|CONTINUED ALERT|CANCEL WARNING):.*$/m.exec(a.message)?.[0]?.trim() ?? a.product_id,
    })),
    n0nbh: ham,
  };
});

export async function soundings(): Promise<Sounding[]> {
  const raw = await json<any[]>('https://prop.kc2g.com/api/stations.json', { feed: 'KC2G / GIRO ionosondes', ttl: 600, check: isList });
  const now = Date.now();
  return raw.flatMap((s) => {
    const time = utc(s.time);
    const age = now - time;
    // cs is the autoscaler's own confidence, 0-100; -1 means not stated.
    if (!(s.fof2 > 1) || !(s.mufd > 1) || age > 2 * 3600000 || (s.cs >= 0 && s.cs < 40)) return [];
    const lon = Number(s.station.longitude);
    return [{
      name: s.station.name, lat: Number(s.station.latitude), lon: lon > 180 ? lon - 360 : lon, time,
      fof2: s.fof2, mufd: s.mufd, md: clamp(Number(s.md) || s.mufd / s.fof2, 2.2, 4.5),
      confidence: (s.cs > 0 ? s.cs / 100 : 0.5) * Math.exp(-age / (3 * 3600000)),
    }];
  });
}

export async function drap(): Promise<Grid & { valid: string; message: string; fetchedAt: number }> {
  const { body: t, at: fetchedAt } = await cached(SWPC + 'text/drap_global_frequencies.txt', { feed: 'NOAA D-RAP', ttl: 300, check: has(/^\s*-?\d+\s*\|/m) });
  const lines = t.split('\n');
  const rows = lines.filter((l) => /^\s*-?\d+\s*\|/.test(l)).map((l) => {
    const [lat, vals] = l.split('|');
    return { lat: Number(lat), v: vals.trim().split(/\s+/).map(Number) };
  }).sort((a, b) => a.lat - b.lat);
  if (rows.length < 10) throw new Error('D-RAP format not recognised');
  const pick = (re: RegExp) => re.exec(t)?.[1]?.trim() ?? '';
  return {
    lat0: rows[0].lat, lon0: -178, dLat: rows[1].lat - rows[0].lat, dLon: 4, rows: rows.length, cols: rows[0].v.length,
    values: rows.flatMap((r) => r.v), valid: pick(/Valid At : (.*)/), message: pick(/X-RAY Message : (.*)/), fetchedAt,
  };
}

export async function aurora(): Promise<Grid & { forecast: string; at: (lat: number, lon: number) => number }> {
  const o = await json(SWPC + 'json/ovation_aurora_latest.json', { feed: 'NOAA OVATION aurora', ttl: 300, check: holds('coordinates', 1) });
  const values: number[] = new Array(181 * 360).fill(0);
  for (const [lon, lat, v] of o.coordinates as [number, number, number][]) values[(lat + 90) * 360 + (((lon + 180) % 360) + 360) % 360] = v;
  return {
    lat0: -90, lon0: -180, dLat: 1, dLon: 1, rows: 181, cols: 360, values, forecast: o['Forecast Time'],
    at: (lat, lon) => values[Math.round(lat + 90) * 360 + (Math.round(lon + 180) % 360)] ?? 0,
  };
}

export const ionosphere = () => memo('iono', 300, async (): Promise<Ionosphere & { basis: NonNullable<Ionosphere['basis']> }> => {
  const [s, snd, d] = await Promise.all([solar(), soundings().catch(() => []), settle(drap())]);
  // Effective sunspot number from the solar flux (standard quadratic fit), which tracks the ionosphere better than daily counts.
  const fromFlux = s.sfi ? Math.max(0, 1.61 * (s.sfi - 67) - 0.0013 * (s.sfi - 67) ** 2) : null;
  // A flare is over in an hour or so and a storm in a day, so old values would describe weather that has passed.
  const flare = d && Date.now() - d.fetchedAt <= 3600000 ? d : null;
  const storm = s.kpAt !== null && Date.now() - s.kpAt <= 6 * 3600000;
  // With every source down, a middling sun and a quiet field are assumed. basis tells callers so.
  return { time: Date.now(), ssn: Math.min(200, fromFlux ?? s.ssn ?? 50), kp: (storm ? s.kp : null) ?? 2, kpHistory: storm ? s.kpHistory.slice(-16).map((k) => k.kp) : [], soundings: snd, drap: flare, basis: { solarAt: s.solarAt, soundings: snd.length } };
});
