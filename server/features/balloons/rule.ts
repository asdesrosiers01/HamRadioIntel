// The balloon alert. Distances are worked out here, from the exact station.
import { direction, GAP, heightText, KIND_NAMES, mhzText, milesText, phaseText, type Balloon, type Settings } from '../../../shared/features/balloons.ts';
import type { Finding, Verdict } from '../../../shared/notices.ts';

const MIN = 60000;
export const CLEAR_MINUTES = 60;
/** Short breaks of SondeHub do not count as "could not check". */
export const BREAK_MS = 20 * MIN;
export type Sources = {
  aprs: { state: 'ok' | 'unknown' | 'off'; reason: string };
  /** since: when it stopped working, or null if it works. */
  sondehub: { on: boolean; since: number | null; never: boolean; /** Balloons already in the air may be missing. */ gap?: boolean; reason: string };
};
const hm = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export function balloonVerdict(balloons: readonly Balloon[], from: Sources, s: Settings, now: number): Verdict {
  if (from.aprs.state === 'off' && !from.sondehub.on) return { state: 'off', reason: 'No balloon source is on' };
  const findings: Finding[] = [];
  for (const b of balloons) {
    if (b.strength === 'possible' && !s.possibleToo) continue;
    const fresh = now - b.time < s.freshMinutes * MIN;
    const what = (b.strength === 'possible' ? 'Possibly a balloon' : KIND_NAMES[b.kind]) + ' ' + b.id + (b.type ? ' (' + b.type + ')' : '');
    const base = { rank: 1, level: 'notice' as const, source: b.source === 'SondeHub' ? 'SondeHub, CC BY-SA 2.0' : 'APRS', observedAt: b.time, ...(b.source === 'SondeHub' ? { url: 'https://sondehub.org' } : {}) };
    if (s.alertOn && fresh && b.miles <= s.miles) findings.push({
      ...base, key: b.kind + ':' + b.id, title: 'Balloon ' + milesText(b.miles) + ' ' + direction(b.bearing),
      body: [what, [heightText(b.altM), phaseText(b.phase)].filter(Boolean).join(', '), mhzText(b.mhz), 'Heard at ' + hm(b.time) + ', ' + Math.max(0, Math.round((now - b.time) / MIN)) + ' min before this check'].join('\n'),
      why: 'It is within ' + s.miles + ' miles of your station.', expiresAt: b.time + CLEAR_MINUTES * MIN, lat: b.lat, lon: b.lon,
    });
    const l = b.landing;
    // Near the ground a balloon is often no longer heard, so a landing still to come counts without a fresh position.
    if (s.landingAlert && l && l.miles <= s.miles && b.phase !== 'landed' && (l.time === null ? fresh : l.time > now)) findings.push({
      ...base, key: 'landing:' + b.kind + ':' + b.id, title: 'Predicted landing ' + milesText(l.miles) + ' away',
      body: [what, 'This is a prediction' + (l.time === null ? '' : ' for ' + hm(l.time)) + '. The real place and time can differ.', mhzText(b.mhz)].join('\n'),
      why: 'The predicted landing is within ' + s.miles + ' miles of your station.', expiresAt: l.time ?? b.time + CLEAR_MINUTES * MIN, lat: l.lat, lon: l.lon,
    });
  }
  if (findings.length) return { state: 'ok', findings };
  // Nothing found counts only if every source that is on could look.
  const h = from.sondehub;
  const why = [
    from.aprs.state === 'unknown' ? from.aprs.reason || 'APRS could not listen' : '',
    h.on && h.since !== null && (h.never || now - h.since >= BREAK_MS) ? 'SondeHub is not connected' + (h.reason ? ': ' + h.reason : '') : h.on && h.since === null && h.gap ? GAP : '',
  ].filter(Boolean);
  return why.length ? { state: 'unknown', reason: why.join('. ') } : { state: 'ok', findings };
}
