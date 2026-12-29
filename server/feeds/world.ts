// Situational awareness: weather, hazards, infrastructure, aircraft, news and the public MeshCore map.
import { XMLParser } from 'fast-xml-parser';
import { WRONG_FORM, cached, freshJson, holds, isList, json, listWith, matches, memo, parseJson, text } from '../cache.ts';
import { publicLocation, station } from '../config.ts';
import { distanceKm, wrapLon } from '../../shared/geo.ts';
import type { Grid } from '../../shared/types.ts';

const list = <T>(x: T | T[] | undefined): T[] => (Array.isArray(x) ? x : x === undefined ? [] : [x]);
const val = (x: any): string => String(typeof x === 'object' && x ? (x['#text'] ?? '') : (x ?? '')).trim();
const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' });
/** Some feeds escape their headlines twice. The result is shown as plain text, never as HTML. */
const NAMED: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
export const unescapeText = (s: string) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w+));/gi, (m, d, h, n) => {
  const c = d ? Number(d) : h ? parseInt(h, 16) : 0;
  return n ? NAMED[n] ?? m : c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : m;
});
const isRss = (b: string) => { if (!xml.parse(b)?.rss?.channel) throw new Error(WRONG_FORM); };
const http = (u: string) => (/^https?:\/\//i.test(u) ? u : undefined);

// Imagery: read each GIBS layer's newest date from the service instead of guessing it.
export const gibs = () => memo('gibs', 1800, async () => {
  const t = await text('https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/1.0.0/WMTSCapabilities.xml', { feed: 'NASA GIBS', ttl: 1800, timeout: 60000, check: matches(/<TileMatrixSet>/) });
  const out: Record<string, { time: string | null; matrix: string }> = {};
  for (const l of t.split('<Layer>').slice(1)) {
    const matrix = /<TileMatrixSet>([^<]+)/.exec(l)?.[1];
    const id = /ResourceURL[^>]*template=["'][^"']*\/best\/([^/]+)\//.exec(l)?.[1];
    if (id && matrix) out[id] = { time: /<Default>([^<]+)/.exec(l)?.[1] ?? null, matrix };
  }
  return out;
});

export const radar = () => json('https://api.rainviewer.com/public/weather-maps.json', { feed: 'RainViewer radar', ttl: 300, check: (b) => { const v = parseJson(b); if (typeof v?.host !== 'string') throw new Error(WRONG_FORM); holds('past')(JSON.stringify(v.radar ?? null)); } });
export type NwsAlert = {
  id: string; geometry: any | null; event: string; headline: string; area: string; expires: string; severity: string; certainty: string;
  sent: string; ends: string | null; /** Event codes such as /O.NEW.KTOP.TO.W.0015.../ */ vtec: string[]; /** Zone and county codes. */ ugc: string[];
};
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
/** Every active Severe or Extreme alert in the US, with the age of the list. Those named by zone only have geometry null. */
export const nwsFeed = async (): Promise<{ alerts: NwsAlert[]; at: number; stale: boolean }> => {
  const r = await freshJson('https://api.weather.gov/alerts/active?status=actual&severity=Extreme,Severe', {
    feed: 'NWS alerts', ttl: 170, check: (b) => { if (!Array.isArray(JSON.parse(b).features)) throw new Error('The reply was not a list of alerts'); },
  });
  return { at: r.at, stale: r.stale, alerts: r.data.features.map((f: any) => {
    const p = f.properties ?? {};
    return {
      id: String(p.id ?? f.id ?? ''), geometry: f.geometry ?? null, event: String(p.event ?? 'Weather alert'), headline: String(p.headline ?? ''), area: String(p.areaDesc ?? ''), expires: p.ends ?? p.expires,
      severity: String(p.severity ?? ''), certainty: String(p.certainty ?? ''), sent: p.sent, ends: p.ends ?? null, vtec: strings(p.parameters?.VTEC), ugc: strings(p.geocode?.UGC),
    };
  }) };
};
/** Alerts that can be drawn. */
export const nwsAlerts = async () => (await nwsFeed()).alerts.filter((a) => a.geometry);
export const nhc = () => json('https://www.nhc.noaa.gov/CurrentStorms.json', { feed: 'NHC storms', ttl: 900, check: holds('activeStorms') });
export const quakes = () => json('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson', { feed: 'USGS earthquakes', ttl: 300, check: holds('features') });
export const eonet = async () => {
  const r = await json('https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=30', { feed: 'NASA EONET', ttl: 1800, check: holds('events') });
  return r.events.map((e: any) => ({
    title: e.title, category: e.categories[0]?.id, link: http(e.sources?.[0]?.url ?? '') ?? http(e.link),
    track: e.geometry.filter((g: any) => g.type === 'Point').map((g: any) => ({ lon: g.coordinates[0], lat: g.coordinates[1], date: g.date, mag: g.magnitudeValue, unit: g.magnitudeUnit })),
  })).filter((e: any) => e.track.length);
};
export const gdacs = async () => {
  const r = xml.parse(await text('https://www.gdacs.org/xml/rss.xml', { feed: 'GDACS disasters', ttl: 900, check: isRss }));
  return list<any>(r.rss.channel.item).filter((i) => val(i['gdacs:iscurrent']) !== 'false').map((i) => ({
    title: val(i.title), link: http(val(i.link)), type: val(i['gdacs:eventtype']) || val(i['dc:subject']).slice(0, 2), level: val(i['gdacs:alertlevel']),
    lat: Number(val(i['geo:Point']?.['geo:lat'])), lon: Number(val(i['geo:Point']?.['geo:long'])), time: Date.parse(val(i.pubDate)),
  })).filter((e) => Number.isFinite(e.lat) && Number.isFinite(e.lon));
};
export const buoys = async () => {
  const t = await text('https://www.ndbc.noaa.gov/data/latest_obs/latest_obs.txt', { feed: 'NDBC buoys', ttl: 1200, check: matches(/^\s*[A-Z0-9]{4,7}\s+-?\d+\.\d+\s+-?\d+\.\d+\s/m) });
  const n = (s: string) => (s === 'MM' ? null : Number(s));
  return t.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.trim().split(/\s+/)).map((c) => ({
    id: c[0], lat: Number(c[1]), lon: Number(c[2]), windDir: n(c[8]), wind: n(c[9]), gust: n(c[10]), wave: n(c[11]), pressure: n(c[15]), air: n(c[17]), water: n(c[18]),
  })).filter((b) => Number.isFinite(b.lat) && Number.isFinite(b.lon));
};

const RAW: Record<string, [string, string, number]> = {
  cables: ['https://www.submarinecablemap.com/api/v3/cable/cable-geo.json', 'TeleGeography cables', 7 * 86400],
  landings: ['https://www.submarinecablemap.com/api/v3/landing-point/landing-point-geo.json', 'TeleGeography landings', 7 * 86400],
  lanes: ['https://raw.githubusercontent.com/newzealandpaul/Shipping-Lanes/main/data/Shipping_Lanes_v1.geojson', 'Shipping lanes', 30 * 86400],
  cq: ['https://raw.githubusercontent.com/HB9HIL/hamradio-zones-geojson/main/cqzones.geojson', 'CQ zones', 30 * 86400],
  itu: ['https://raw.githubusercontent.com/HB9HIL/hamradio-zones-geojson/main/ituzones.geojson', 'ITU zones', 30 * 86400],
  muf: ['https://prop.kc2g.com/renders/current/mufd-normal-now.geojson', 'KC2G MUF contours', 900],
};
export const rawGeo = async (id: string) => {
  const r = Object.hasOwn(RAW, id) ? RAW[id] : undefined;
  return r ? (await cached(r[0], { feed: r[1], ttl: r[2], timeout: 60000, check: holds('features', 1) })).body : null;
};

/** Aircraft near a point: adsb.lol (community ADS-B), with OpenSky as the fallback. */
export async function aircraft(lat: number, lon: number, nm: number) {
  const la = Math.round(lat);
  const lo = Math.round(wrapLon(lon));
  const d = Math.min(250, Math.max(50, Math.ceil(nm / 50) * 50));
  try {
    const { data: r, at } = await freshJson(`https://api.adsb.lol/v2/point/${la}/${lo}/${d}`, { feed: 'adsb.lol aircraft', ttl: 15, disk: false, check: holds('ac') });
    // Old positions are worse than none, and would keep the other source from being asked.
    if (Date.now() - at > 120000) throw new Error('adsb.lol aircraft is unavailable');
    return { source: 'adsb.lol', aircraft: r.ac.filter((a: any) => Number.isFinite(a.lat)).map((a: any) => ({
      hex: a.hex, flight: String(a.flight ?? a.r ?? a.hex).trim(), type: a.t ?? '', lat: a.lat, lon: a.lon, track: a.track ?? 0, kt: a.gs ?? null,
      alt: a.alt_baro === 'ground' ? 0 : (a.alt_baro ?? null), squawk: a.squawk ?? '', emergency: a.emergency && a.emergency !== 'none' ? a.emergency : '' })) };
  } catch {
    const dl = d / 60;
    const { data: r, at } = await freshJson(`https://opensky-network.org/api/states/all?lamin=${la - dl}&lamax=${la + dl}&lomin=${lo - dl * 1.4}&lomax=${lo + dl * 1.4}`, { feed: 'OpenSky aircraft', ttl: 60, disk: false, check: (b) => { const v = parseJson(b); if (!('states' in v) || !(v.states === null || Array.isArray(v.states))) throw new Error(WRONG_FORM); } });
    if (Date.now() - at > 300000) throw new Error('Aircraft positions are unavailable');
    return { source: 'OpenSky', aircraft: (r.states ?? []).filter((s: any) => Number.isFinite(s[6])).map((s: any) => ({
      hex: s[0], flight: String(s[1] || s[0]).trim(), type: '', lat: s[6], lon: s[5], track: s[10] ?? 0, kt: s[9] === null ? null : Math.round(s[9] * 1.944),
      alt: s[8] ? 0 : s[7] === null ? null : Math.round(s[7] * 3.281), squawk: s[14] ?? '', emergency: ['7500', '7600', '7700'].includes(s[14]) ? s[14] : '' })) };
  }
}

/** Air quality on a 9 x 9 grid around the viewer, from the Copernicus model via Open-Meteo. */
export async function airQuality(lat: number, lon: number): Promise<Record<'aqi' | 'pm25' | 'co', Grid>> {
  const step = 1.5;
  const n = 9;
  const lat0 = Math.min(85 - step * n, Math.max(-85, Math.round(lat / 3) * 3 - 6));
  const lon0 = Math.round(lon / 3) * 3 - 6;
  const pts = Array.from({ length: n * n }, (_, i) => [lat0 + Math.floor(i / n) * step, lon0 + (i % n) * step]);
  const r = await json<any[]>('https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' + pts.map((p) => p[0]).join(',') + '&longitude=' + pts.map((p) => wrapLon(p[1])).join(',') +
    '&current=us_aqi,pm2_5,carbon_monoxide', { feed: 'Open-Meteo air quality', ttl: 3600, check: listWith(['current'], n * n) });
  const g = (k: string): Grid => ({ lat0, lon0, dLat: step, dLon: step, rows: n, cols: n, values: r.map((p) => p.current?.[k] ?? null) });
  return { aqi: g('us_aqi'), pm25: g('pm2_5'), co: g('carbon_monoxide') };
}

/** Lowest-atmosphere refractivity gradients. Below -79 N/km VHF/UHF paths stretch; below -157 they duct. */
export function refractivity(tC: number, rh: number, p: number) {
  const es = 6.112 * Math.exp((17.62 * tC) / (243.12 + tC));
  const T = tC + 273.15;
  return (77.6 / T) * (p + (4810 * ((rh / 100) * es)) / T);
}
const LEVELS = [1000, 975, 950, 925, 900, 850];
export const ducting = () => memo('ducting', 1800, async () => {
  const c = publicLocation();
  const step = 1;
  const n = 9;
  const lat0 = c.lat - 4;
  const lon0 = c.lon - 4;
  const pts = Array.from({ length: n * n }, (_, i) => [lat0 + Math.floor(i / n) * step, lon0 + (i % n) * step]);
  const r = await json<any[]>('https://api.open-meteo.com/v1/forecast?latitude=' + pts.map((p) => p[0].toFixed(1)).join(',') + '&longitude=' + pts.map((p) => wrapLon(p[1]).toFixed(1)).join(',') +
    '&hourly=' + LEVELS.flatMap((l) => ['temperature_', 'relative_humidity_', 'geopotential_height_'].map((v) => v + l + 'hPa')).join(',') + '&forecast_hours=1', { feed: 'Open-Meteo refractivity', ttl: 3600, timeout: 60000, check: listWith(['hourly'], n * n) });
  const values = r.map((p) => {
    const lv = LEVELS.map((l) => ({
      h: p.hourly['geopotential_height_' + l + 'hPa']?.[0], N: refractivity(p.hourly['temperature_' + l + 'hPa']?.[0], p.hourly['relative_humidity_' + l + 'hPa']?.[0], l),
    })).filter((x) => Number.isFinite(x.h) && Number.isFinite(x.N) && x.h > (p.elevation ?? 0));
    let min: number | null = null;
    for (let i = 1; i < lv.length; i++) {
      if (lv[i].h > 2500) break;
      const g = (lv[i].N - lv[i - 1].N) / ((lv[i].h - lv[i - 1].h) / 1000);
      if (min === null || g < min) min = g;
    }
    return min === null ? null : Math.round(min);
  });
  const here = values[40];
  return {
    grid: { lat0, lon0, dLat: step, dLon: step, rows: n, cols: n, values } as Grid, here,
    summary: here === null ? 'No data' : here <= -157 ? 'Ducting likely' : here <= -100 ? 'Strongly enhanced' : here <= -79 ? 'Enhanced' : here <= -50 ? 'Slightly enhanced' : 'Normal',
  };
});

/** MeshCore nodes that chose to publish a position on the official map. */
export const mesh = () => memo('mesh', 1800, async () => {
  const r = await json<any[]>('https://map.meshcore.io/api/v1/nodes', { feed: 'MeshCore map', ttl: 3600, timeout: 90000, check: listWith(['public_key'], 1) });
  const cut = Date.now() - 30 * 86400000;
  return r.flatMap((n) => {
    const time = Date.parse(n.last_advert);
    if (!(time > cut) || !Number.isFinite(n.adv_lat) || !Number.isFinite(n.adv_lon) || (!n.adv_lat && !n.adv_lon) || Math.abs(n.adv_lat) > 90 || Math.abs(n.adv_lon) > 180) return [];
    return [{ key: String(n.public_key).slice(0, 12), type: n.type, name: String(n.adv_name ?? ''), lat: n.adv_lat, lon: n.adv_lon, time, mhz: n.params?.freq ?? null, sf: n.params?.sf ?? null, bw: n.params?.bw ?? null }];
  });
});

/** The whole list as published, with its age. A short or broken reply never replaces a good one. */
export const repeaterList = () => freshJson<any[]>('https://hearham.com/api/repeaters/v1', {
  feed: 'hearham.com repeaters', ttl: 86400, timeout: 90000, check: (b) => { isList(b); if (parseJson(b).length < 1000) throw new Error('The list was too short'); },
});
export const repeaters = () => memo('repeaters', 86400, async () => {
  const r = (await repeaterList()).data;
  return r.filter((x) => x.frequency > 0 && Math.abs(x.latitude) <= 90 && Math.abs(x.longitude) <= 180).map((x) => ({
    call: String(x.callsign ?? ''), mhz: x.frequency / 1e6, offset: (x.offset ?? 0) / 1e6, mode: String(x.mode ?? ''), tone: String(x.encode ?? ''), rxTone: String(x.decode ?? ''),
    city: String(x.city ?? ''), group: String(x.group ?? ''), node: String(x.internet_node ?? ''), up: x.operational === 1, lat: x.latitude, lon: x.longitude,
  }));
});
export const nearRepeaters = async (km: number) => {
  const s = station();
  return (await repeaters()).map((r) => ({ ...r, km: distanceKm(s, r) })).filter((r) => r.km <= km).sort((a, b) => a.km - b.km);
};

// Carrier groups: the U.S. Naval Institute publishes a weekly list by sea region. This places each
// carrier at the middle of the named region. It is not a tracked position.
const SEAS: [RegExp, number, number][] = [
  [/south china sea/i, 13, 114], [/east china sea/i, 29, 125], [/philippine sea/i, 19, 131], [/sea of japan/i, 40, 135], [/arabian sea/i, 17, 63], [/red sea/i, 20, 38.5],
  [/gulf of aden/i, 12.5, 48], [/gulf of oman/i, 24.8, 58.5], [/persian gulf|arabian gulf/i, 26.5, 52], [/eastern mediterranean/i, 34, 30], [/mediterranean/i, 36, 18],
  [/adriatic/i, 42.5, 16], [/north sea/i, 56, 3], [/norwegian sea/i, 67, 5], [/baltic/i, 57, 19], [/caribbean/i, 15, -72], [/indian ocean/i, -5, 78],
  [/western pacific/i, 20, 140], [/eastern pacific/i, 25, -125], [/central pacific/i, 20, -165], [/pacific/i, 25, -150], [/western atlantic/i, 33, -72], [/north atlantic/i, 48, -35], [/atlantic/i, 34, -60],
  [/yokosuka|japan/i, 35.1, 139.8], [/san diego|california|calif/i, 32, -118.5], [/norfolk|virginia/i, 36.5, -75], [/bremerton|wash/i, 48, -125.5], [/hawaii|pearl harbor/i, 20.8, -158], [/guam/i, 13.4, 144.6],
  [/singapore/i, 1.2, 104.2], [/bahrain/i, 26.2, 50.7], [/korea/i, 35, 129.6], [/south america/i, -30, -45], [/u\.k\.|united kingdom|england/i, 50.5, -1.2],
];
export function parseFleet(html: string) {
  const clean = html.replace(/<figure[\s\S]*?<\/figure>|<figcaption[\s\S]*?<\/figcaption>/g, '')
    .replace(/<(?!\/?h2\b)[^>]+>/g, '').replace(/&nbsp;|\u{a0}/gu, ' ');
  const out: { ship: string; hull: string; region: string; lat: number; lon: number }[] = [];
  let region = '';
  for (const m of clean.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>|USS\s+([A-Z][\w.' -]{2,40}?)\s*\((CVN-\d+)\)/g)) {
    if (m[1] !== undefined) { region = m[1].replace(/<[^>]+>|&nbsp;/g, ' ').replace(/\s+/g, ' ').trim(); continue; }
    if (!region || out.some((o) => o.hull === m[3])) continue;
    const s = SEAS.find((x) => x[0].test(region));
    if (s) out.push({ ship: 'USS ' + m[2].trim(), hull: m[3], region, lat: s[1], lon: s[2] });
  }
  return out;
}
export const fleet = async () => {
  const r = xml.parse(await text('https://news.usni.org/category/fleet-tracker/feed', { feed: 'USNI Fleet Tracker', ttl: 6 * 3600, check: isRss }));
  const item = list<any>(r.rss.channel.item).find((i) => /Fleet and Marine Tracker/i.test(val(i.title)));
  if (!item) return { published: null, link: undefined, groups: [] };
  return { published: Date.parse(val(item.pubDate)), link: http(val(item.link)), groups: parseFleet(val(item['content:encoded'])) };
};

const FEEDS: { name: string; url: string; topic: 'ham' | 'world' | 'space' | 'defense' }[] = [
  { name: 'ARRL', url: 'https://www.arrl.org/news/rss', topic: 'ham' },
  { name: 'DX World', url: 'https://www.dx-world.net/feed/', topic: 'ham' },
  { name: 'NG3K DXpeditions', url: 'https://www.ng3k.com/adxo.xml', topic: 'ham' },
  { name: 'SWLing Post', url: 'https://swling.com/blog/feed/', topic: 'ham' },
  { name: 'BBC World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml', topic: 'world' },
  { name: 'USNI News', url: 'https://news.usni.org/feed', topic: 'defense' },
];
export const news = () => memo('news', 300, async () => {
  const items = (await Promise.all(FEEDS.map(async (f) => {
    try {
      const r = xml.parse(await text(f.url, { feed: f.name, ttl: 900, check: isRss }));
      // Headlines and links only; the articles stay with their publishers.
      return list<any>(r.rss.channel.item).slice(0, 12).map((i) => ({ source: f.name, topic: f.topic, title: unescapeText(val(i.title)), link: http(val(i.link)), time: Date.parse(val(i.pubDate)) || null }));
    } catch { return []; }
  }))).flat();
  return items.sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
});
