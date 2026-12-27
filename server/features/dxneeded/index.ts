import type { ServerFeature } from '../../core/feature.ts';
import { bus } from '../../core/exchange.ts';
import { feedStatus } from '../../cache.ts';
import { isConfigured, section, station } from '../../config.ts';
import { credits, qsos } from '../../adif.ts';
import { dx, pota, psk, wsprArea } from '../../feeds/spots.ts';
import { recentDecodes } from '../../links/wsjtx.ts';
import { equipment } from '../../links/state.ts';
import { pathNow } from '../../propagation.ts';
import { bandOf } from '../../../shared/bands.ts';
import { toGrid } from '../../../shared/geo.ts';
import { planTune, type Licence, type TunePlan, type TuneRequest } from '../../../shared/privileges.ts';
import { findingsOf, findNeeds, NO_LOG, OUTSIDE, readLog, senderOf, statesOfPark, type LogSummary, type NeededItem, type NeededReply, type Sighting, unread } from '../../../shared/needed.ts';
import type { Settings } from '../../../shared/features/dxneeded.ts';
import type { Verdict } from '../../../shared/notices.ts';
import { openFor } from './open.ts';
import { reference, type Reference } from './reference.ts';

const MIN = 60000;
/** Stations stay on the list this long, or for as long as they can alert. */
const LIST_MS = 60 * MIN;
const STALE_MS = 15 * MIN;
const MOST = 300;

/** What the engine and the page need. failed: nothing could be judged, which is not the same as nothing needed. */
type Result = NeededReply & { failed: boolean };
let summary: Promise<LogSummary> | null = null;
let last: { key: string; at: number; value: Promise<Result> } | null = null;
const forget = () => { summary = null; last = null; };

type Privileges = { licence?: Licence; extraMarginHz?: number };
/** Without a licence class nothing is said, and nothing is held back. */
export const licenceNote = (i: Pick<NeededItem, 'mhz' | 'mode' | 'info'>, p: Privileges, plan: (t: TuneRequest) => TunePlan = planTune): string => {
  if (!p.licence || p.licence === 'none') return '';
  const t = { mhz: i.mhz, licence: p.licence, extraMarginHz: p.extraMarginHz ?? 0 };
  const r = plan({ ...t, mode: i.mode || undefined, info: i.info });
  // An unknown mode is no fault of the licence, so it is outside only if no mode would fit.
  return r.ok || (r.modeUnknown && ['CW', 'SSB', 'DATA'].some((mode) => plan({ ...t, mode }).ok)) ? '' : OUTSIDE;
};

type Rows<T extends (...a: any[]) => Promise<any[]>> = Awaited<ReturnType<T>>;
export function sightings(rows: { dx: Rows<typeof dx>; pota: Rows<typeof pota>; psk: Rows<typeof psk>; decodes: ReturnType<typeof recentDecodes> }, ref: Reference): Sighting[] {
  const out: Sighting[] = [];
  const middle = (call: string) => { const c = ref.entityOf(call); const at = c && ref.centre(c.dxcc); return { lat: at?.lat ?? null, lon: at?.lon ?? null, centre: true }; };
  for (const s of rows.dx) out.push({ call: s.call, mhz: s.khz / 1000, band: s.band, mode: '', info: s.info, time: s.time, source: 'DX Summit', lat: s.lat, lon: s.lon, centre: true, dxcc: ref.byName(s.country) });
  for (const s of rows.pota) {
    const call = String(s.call ?? '');
    const where = String(s.where ?? '');
    const c = ref.entityOf(call);
    // Park locations name the country by its ISO code, so only the United States can be compared.
    const us = !!c && [291, 6, 110].includes(c.dxcc);
    const states = statesOfPark(where);
    const dxcc = states.length ? (states.every((x) => x === 'AK') ? 6 : states.every((x) => x === 'HI') ? 110 : 291) : us && where.trim() ? -1 : null;
    out.push({ call, mhz: s.khz / 1000, band: bandOf(s.khz / 1000)?.id ?? '', mode: String(s.mode ?? ''), info: String(s.note ?? ''), time: s.time, source: 'Parks on the Air', lat: s.lat, lon: s.lon,
      grid: toGrid(s.lat, s.lon, 4), gridGrade: 'possible', park: states, dxcc });
  }
  for (const s of rows.psk) out.push({ call: s.tx, mhz: s.mhz, band: s.band, mode: s.mode, info: '', time: s.time, source: 'PSK Reporter', lat: s.txLat, lon: s.txLon, grid: s.txGrid, gridGrade: 'likely' });
  for (const d of rows.decodes) {
    const call = d.call ?? senderOf(d.message);
    if (!call || !d.mhz) continue;
    const at = d.lat !== null && d.lon !== null ? { lat: d.lat, lon: d.lon } : middle(call);
    out.push({ call, mhz: d.mhz, band: bandOf(d.mhz)?.id ?? '', mode: d.mode ?? '', info: '', time: d.time, source: 'WSJT-X', ...at, ...(d.grid ? { grid: d.grid, gridGrade: 'reported' as const } : {}) });
  }
  return out;
}

async function compute(now: number): Promise<Result> {
  const s = section<Settings>('dxneeded');
  const none = { ready: false, reason: '', log: { contacts: 0, countries: 0, states: 0, grids: 0, estimated: 0 }, ctyDate: '', items: [], sources: [], failed: false };
  // The example station must not be sent anywhere.
  if (!isConfigured()) return { ...none, reason: 'Enter your callsign and location under Setup first.' };
  const ref = await reference();
  const log = await (summary ??= Promise.all([qsos(), credits()]).then(([q, c]) => readLog(q, c, ref)).catch((e) => { summary = null; throw e; }));
  const counts = { contacts: log.contacts, countries: log.country.size, states: log.state.size, grids: log.grid.size, estimated: log.estimated };
  if (!log.contacts) return { ...none, reason: NO_LOG, log: counts, ctyDate: ref.ctyDate };

  const got = await Promise.allSettled([dx(), pota(), psk('area'), wsprArea(Math.max(30, s.nearbyMinutes))]);
  const feeds = feedStatus();
  const sources = ['DX Summit cluster', 'Parks on the Air', 'PSK Reporter', 'WSPR.live'].map((name, i) => {
    const f = feeds.find((x) => x.feed === name);
    return { name, ok: got[i].status === 'fulfilled' && !!f?.ok && Math.abs(now - (f.lastGood ?? 0)) < STALE_MS, at: f?.lastGood ?? null };
  });
  const rows = <T,>(r: PromiseSettledResult<T[]>): T[] => (r.status === 'fulfilled' ? r.value : []);
  const [dxRows, potaRows, pskRows, wsprRows] = [rows(got[0]), rows(got[1]), rows(got[2]), rows(got[3])];
  const reportsFailed = !sources[2].ok && !sources[3].ok;
  const decodes = recentDecodes();
  const w = equipment.wsjtx;
  if (w.state !== 'off') sources.push({ name: 'WSJT-X', ok: w.state === 'connected', at: decodes[0]?.time ?? null });
  const failed = !sources.some((x) => x.ok && x.name !== 'WSPR.live');

  const st = station();
  const found = findNeeds({ sightings: sightings({ dx: dxRows, pota: potaRows, psk: pskRows, decodes }, ref), log, basis: s.basis, self: st.callsign, now, maxAgeMs: Math.max(LIST_MS, s.maxSpotMinutes * MIN), ref });
  const items: NeededItem[] = [];
  const reports = [...pskRows, ...wsprRows];
  for (const [n, i] of found.slice(0, MOST).entries()) {
    items.push({ ...i, licence: licenceNote(i, section<Privileges>('privileges')), open: await openFor(i, { here: st, now, settings: s, decodes, reports, reportsFailed, path: pathNow }) });
    // The server stays responsive while a long list is judged.
    if (n % 10 === 9) await new Promise((r) => setImmediate(r));
  }
  return { ready: true, reason: failed ? 'No source of spots could be read, so it is not known what is on the air.' : '', log: counts, ctyDate: ref.ctyDate, items, sources, failed };
}
/** At most once a minute, unless the log, the settings or the station changed. */
export function needed(now = Date.now()): Promise<Result> {
  const { callsign, lat, lon } = station();
  const key = JSON.stringify([isConfigured(), callsign, lat, lon, section('dxneeded'), section('privileges')]);
  if (last && last.key === key && now >= last.at && now - last.at < MIN) return last.value;
  const mine = { key, at: now, value: compute(now) };
  last = mine;
  mine.value.catch(() => { if (last === mine) last = null; });
  return mine.value;
}

export const feature: ServerFeature = {
  id: 'dxneeded', sections: ['dxneeded'],
  routes(r) { r.get('needed', async () => { const { failed, ...reply } = await needed(); return reply; }); },
  start() {
    forget();
    bus.on('log', forget);
    return () => { bus.off('log', forget); };
  },
  rules: [{
    kind: 'dx', name: 'Needed DX', everySec: 60,
    on: () => section<Settings>('dxneeded').alertOn,
    clearMinutes: () => section<Settings>('dxneeded').repeatHours * 60,
    maxPerHour: () => section<Settings>('dxneeded').maxPerHour,
    async check(now): Promise<Verdict> {
      const s = section<Settings>('dxneeded');
      if (!s.kinds.length) return { state: 'off', reason: 'Nothing is chosen to alert for' };
      const r = await needed(now);
      if (!r.ready) return { state: 'off', reason: r.reason };
      if (r.failed) return { state: 'unknown', reason: r.reason };
      const findings = findingsOf(r.items, s, now);
      // Nothing found counts only if every service could be read.
      const why = unread(r.sources);
      return !findings.length && why ? { state: 'unknown', reason: why } : { state: 'ok', findings };
    },
  }],
};
