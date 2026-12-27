// Weather and amateur balloons, from APRS and, if the owner turns it on, from SondeHub.
import path from 'node:path';
import type { Balloon, BalloonsReply, Settings } from '../../../shared/features/balloons.ts';
import { bearingDeg, distanceKm } from '../../../shared/geo.ts';
import { DATA_DIR } from '../../cache.ts';
import { publicLocation, section, station } from '../../config.ts';
import { exchange, type BalloonReport } from '../../core/exchange.ts';
import type { ServerFeature } from '../../core/feature.ts';
import { links } from '../../core/links.ts';
import { supervise } from '../../core/supervise.ts';
import { balloonVerdict, CLEAR_MINUTES, type Sources } from './rule.ts';
import { createReader, follow, GONE_MS, phaseOf, place, trackOf, type Flight, type Reader } from './sondehub.ts';

const LINK = 'SondeHub';
const MILE = 1.609344;
const fromAprs = new Map<string, Flight>();
const possible = new Set<string>();
const fromSondehub = new Map<string, Flight>();
let reader: Reader | null = null;

/** Reads what APRS heard. The fixes come from the air, so they are checked like any other data. */
export function hearAprs(now: number): BalloonReport {
  let r: BalloonReport;
  try { r = exchange.aprsBalloons(); } catch (e: any) { r = { state: 'unknown', reason: 'APRS: ' + (e?.message ?? e), fixes: [] }; }
  const listed = new Set<string>();
  for (const f of [...r.fixes].sort((a, b) => a.time - b.time)) {
    const p = place(f.lat, f.lon);
    if (!p || !f.id || !(f.time > now - GONE_MS && f.time < now + 10 * 60000)) continue;
    const key = 'aprs:' + f.id;
    listed.add(key);
    follow(fromAprs, { ...p, id: f.id, kind: 'aprs', altM: Number.isFinite(f.altM) ? f.altM : null, climbMs: Number.isFinite(f.climbMs) ? f.climbMs : null, mhz: null, type: '', time: Math.min(f.time, now) });
    if (f.strength === 'likely') possible.delete(key); else possible.add(key);
  }
  for (const [k, f] of fromAprs) if (!listed.has(k) || now - f.time >= GONE_MS) { fromAprs.delete(k); possible.delete(k); }
  return r;
}

export function listBalloons(now: number): Balloon[] {
  const here = station();
  const out: Balloon[] = [];
  for (const list of [fromAprs, fromSondehub]) for (const [key, f] of list) {
    if (now - f.time >= GONE_MS) continue;
    const km = distanceKm(here, f);
    out.push({
      id: f.id, kind: f.kind, source: f.kind === 'aprs' ? 'APRS' : 'SondeHub', strength: possible.has(key) ? 'possible' : 'likely', lat: f.lat, lon: f.lon, altM: f.altM, climbMs: f.climbMs, phase: phaseOf(f), mhz: f.mhz, type: f.type, time: f.time,
      km, miles: km / MILE, bearing: bearingDeg(here, f), track: trackOf(f), landing: f.landing && { ...f.landing, miles: distanceKm(here, f.landing) / MILE },
    });
  }
  return out.sort((a, b) => a.km - b.km);
}
const settings = () => section<Settings>('balloons');
const linkNow = () => links().find((l) => l.name === LINK);

export const feature: ServerFeature = {
  id: 'balloons',
  sections: ['balloons.sondehubOn', 'balloons.watchKm', 'balloons.amateur'],
  needs: ['location'],
  routes(r) {
    r.get('balloons', (): BalloonsReply => {
      const now = Date.now();
      const aprs = hearAprs(now);
      const link = settings().sondehubOn ? linkNow() : undefined;
      return { balloons: listBalloons(now), sources: { aprs: aprs.state === 'ok' ? 'on' : aprs.state, aprsReason: aprs.reason, sondehub: link?.state ?? 'off', sondehubDetail: link?.detail ?? '', sondehubGap: settings().sondehubOn && !!reader?.health().gap } };
    });
  },
  start(ctx) {
    const s = settings();
    if (!s.sondehubOn) { fromSondehub.clear(); return; }
    const { lat, lon } = station();
    const mine = createReader({ file: path.join(DATA_DIR, 'balloons.json'), settings: s, here: { lat, lon }, publicHere: publicLocation(), flights: fromSondehub, link: (state, detail) => ctx.link(LINK, state, detail) });
    reader = mine;
    mine.sweep();
    const timer = setInterval(() => mine.sweep(), 60000);
    const stop = supervise({ name: LINK, minMs: 60000, maxMs: 30 * 60000, open: mine.open });
    return () => { clearInterval(timer); stop(); if (reader === mine) reader = null; };
  },
  rules: [{
    kind: 'balloon', name: 'Balloons', everySec: 60,
    on: () => settings().alertOn || settings().landingAlert,
    clearMinutes: () => CLEAR_MINUTES,
    async check(now) {
      const s = settings();
      const aprs = hearAprs(now);
      const link = linkNow();
      const from: Sources = { aprs, sondehub: { on: s.sondehubOn, ...(reader?.health() ?? { since: 0, never: true }), reason: link?.detail ?? '' } };
      return balloonVerdict(listBalloons(now), from, s, now);
    },
  }],
};
