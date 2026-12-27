// Who is on the air: WSPR, PSK Reporter, POTA, DX cluster, and summits seen on the cluster.
import { XMLParser } from 'fast-xml-parser';
import { isList, json, memo, parseJson, text } from '../cache.ts';
import { station, validCall } from '../config.ts';
import { fromGrid, toGrid, type LatLon } from '../../shared/geo.ts';
import { HF_BANDS, bandOf } from '../../shared/bands.ts';

export type Spot = {
  time: number; tx: string; rx: string; txLat: number; txLon: number; rxLat: number; rxLon: number;
  mhz: number; band: string; mode: string; snr: number | null; powerDbm?: number; km?: number;
  /** Locators as reported, or ''. */
  txGrid: string; rxGrid: string;
};
const utc = (s: string) => Date.parse(s.replace(' ', 'T') + (/Z$/.test(s) ? '' : 'Z'));

async function wspr<T = any>(sql: string, ttl: number): Promise<T[]> {
  const r = await json('https://db1.wspr.live/?query=' + encodeURIComponent(sql + ' FORMAT JSONCompact'), { feed: 'WSPR.live', ttl, disk: false, check: (b) => isList(JSON.stringify(parseJson(b)?.data ?? null)) });
  return r.data;
}
const bandId = (code: number) => HF_BANDS.find((b) => b.wspr === Number(code))?.id;
const COLS = 'toUnixTimestamp(time), tx_sign, rx_sign, tx_lat, tx_lon, rx_lat, rx_lon, frequency, snr, power, distance, tx_loc, rx_loc';
const toSpot = (r: any[]): Spot => ({
  time: r[0] * 1000, tx: r[1], rx: r[2], txLat: r[3], txLon: r[4], rxLat: r[5], rxLon: r[6], mhz: Number(r[7]) / 1e6,
  band: bandOf(Number(r[7]) / 1e6)?.id ?? '', mode: 'WSPR', snr: r[8], powerDbm: r[9], km: r[10],
  txGrid: String(r[11] ?? ''), rxGrid: String(r[12] ?? ''),
});

export function wsprMine(hours = 24) {
  const c = station().callsign;
  if (!validCall(c) || c === 'N0CALL') return Promise.resolve([] as Spot[]);
  return wspr(`SELECT ${COLS} FROM wspr.rx WHERE time > now() - ${hours * 3600} AND (tx_sign = '${c}' OR rx_sign = '${c}') ORDER BY time DESC LIMIT 2000`, 180).then((r) => r.map(toSpot));
}

const box = (p: 'tx' | 'rx') => {
  const g = fromGrid(toGrid(station().lat, station().lon, 4))!;
  return `${p}_lat BETWEEN ${(g.lat - 1.5).toFixed(1)} AND ${(g.lat + 1.5).toFixed(1)} AND ${p}_lon BETWEEN ${(g.lon - 2).toFixed(1)} AND ${(g.lon + 2).toFixed(1)}`;
};
/** Everything heard by, or heard from, stations within roughly 150 km. */
export const wsprArea = (minutes = 30) =>
  wspr(`SELECT ${COLS} FROM wspr.rx WHERE time > now() - ${minutes * 60} AND ((${box('tx')}) OR (${box('rx')})) ORDER BY time DESC LIMIT 5000`, 180).then((r) => r.map(toSpot));

/** Worldwide activity, one weighted point per receiver square. */
export const wsprHeat = (band?: string) => {
  const code = HF_BANDS.find((b) => b.id === band)?.wspr;
  return wspr(`SELECT round(tx_lat), round(tx_lon), count() FROM wspr.rx WHERE time > now() - 1800 ${code ? 'AND band = ' + code : ''} GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 6000`, 600);
};

/** Local transmitters, who heard them, and every receiver active on each band: the raw material for scoring the model. */
export async function wsprTruth() {
  const [heard, rx] = await Promise.all([
    wspr(`SELECT band, tx_sign, any(tx_lat), any(tx_lon), rx_sign, max(power), quantileExact(0.5)(snr) FROM wspr.rx WHERE time > now() - 3600 AND ${box('tx')} GROUP BY band, tx_sign, rx_sign LIMIT 20000`, 900),
    wspr(`SELECT band, rx_sign, any(rx_lat), any(rx_lon), count() FROM wspr.rx WHERE time > now() - 3600 GROUP BY band, rx_sign HAVING count() >= 3 LIMIT 20000`, 900),
  ]);
  return {
    heard: heard.flatMap((r) => (bandId(r[0]) ? [{ band: bandId(r[0])!, tx: r[1] as string, txLat: r[2], txLon: r[3], rx: r[4] as string, dbm: r[5], snr: r[6] }] : [])),
    receivers: rx.flatMap((r) => (bandId(r[0]) ? [{ band: bandId(r[0])!, rx: r[1] as string, lat: r[2], lon: r[3] }] : [])),
  };
}

const attr = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', isArray: (n) => n === 'receptionReport', processEntities: true });
export async function psk(kind: 'mine' | 'area'): Promise<Spot[]> {
  const s = station();
  if (kind === 'mine' && (!validCall(s.callsign) || s.callsign === 'N0CALL')) return [];
  const q = kind === 'mine'
    ? 'callsign=' + encodeURIComponent(s.callsign) + '&flowStartSeconds=-21600&rptlimit=2000'
    : 'callsign=' + toGrid(s.lat, s.lon, 4) + '&modify=grid&flowStartSeconds=-900&rptlimit=1500';
  // PSK Reporter asks clients not to query more than once every five minutes.
  const xml = await text('https://retrieve.pskreporter.info/query?rronly=1&' + q, { feed: 'PSK Reporter', ttl: 330, check: (b) => { if (!b.includes('<receptionReports')) throw new Error('The reply was not in the expected form'); } });
  const reports: any[] = attr.parse(xml).receptionReports?.receptionReport ?? [];
  return reports.flatMap((r) => {
    const a = fromGrid(String(r.senderLocator ?? '').slice(0, 6));
    const b = fromGrid(String(r.receiverLocator ?? '').slice(0, 6));
    const mhz = Number(r.frequency) / 1e6;
    if (!a || !b || !(mhz > 0)) return [];
    return [{
      time: Number(r.flowStartSeconds) * 1000, tx: String(r.senderCallsign), rx: String(r.receiverCallsign),
      txLat: a.lat, txLon: a.lon, rxLat: b.lat, rxLon: b.lon, mhz, band: bandOf(mhz)?.id ?? '', mode: String(r.mode ?? ''),
      snr: r.sNR === undefined ? null : Number(r.sNR), txGrid: String(r.senderLocator ?? ''), rxGrid: String(r.receiverLocator ?? ''),
    }];
  });
}

export async function pota() {
  const r = await json<any[]>('https://api.pota.app/spot/activator', { feed: 'Parks on the Air', ttl: 60, disk: false, check: isList });
  return r.filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude)).map((s) => ({
    call: s.activator, khz: Number(s.frequency), mode: s.mode, ref: s.reference, name: s.name, where: s.locationDesc,
    lat: s.latitude, lon: s.longitude, time: utc(s.spotTime), by: s.spotter, note: s.comments ?? '',
  }));
}

export type DxSpot = { time: number; call: string; de: string; khz: number; info: string; country: string; lat: number; lon: number; deLat: number | null; deLon: number | null; band: string; summit: string | null };
const SUMMIT = /\b([A-Z0-9]{1,3}\/[A-Z]{2}-\d{3})\b/;
export async function dx(): Promise<DxSpot[]> {
  const r = await json<any[]>('http://www.dxsummit.fi/api/v1/spots', { feed: 'DX Summit cluster', ttl: 60, disk: false, check: isList });
  return r.flatMap((s) => {
    if (!Number.isFinite(s.dx_latitude) || !Number.isFinite(s.dx_longitude)) return [];
    const khz = Number(s.frequency);
    // DX Summit reports longitude as positive west.
    return [{
      time: utc(s.time), call: String(s.dx_call), de: String(s.de_call).replace(/-[@#].*$/, ''), khz, info: String(s.info ?? ''), country: String(s.dx_country ?? ''),
      lat: s.dx_latitude, lon: -s.dx_longitude, deLat: s.de_latitude ?? null, deLon: Number.isFinite(s.de_longitude) ? -s.de_longitude : null,
      band: bandOf(khz / 1000)?.id ?? '', summit: SUMMIT.exec(String(s.info ?? '').toUpperCase())?.[1] ?? null,
    }];
  });
}
// The SOTA API may not be used by AI-written software without SOTA's approval, so this app does not
// call it. Activations are recognised from summit references in public cluster spots instead.
const seen = new Map<string, DxSpot>();
export const summits = () => memo('summits', 60, async () => {
  for (const s of await dx()) if (s.summit) seen.set(s.call + s.summit, s);
  for (const [k, s] of seen) if (Date.now() - s.time > 2 * 3600000) seen.delete(k);
  return [...seen.values()];
});
