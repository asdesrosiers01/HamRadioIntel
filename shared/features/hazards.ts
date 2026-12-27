import type { Section, SettingsOf } from '../sections.ts';

export const section = {
  id: 'hazards', title: 'Lightning, smoke and fire', group: 'alerts', note: 'Lightning data is usually 15 to 30 minutes behind. Not a safety warning.',
  fields: [
    { key: 'lightningOn', type: 'bool', label: 'Alert me to lightning', default: true },
    { key: 'miles', type: 'num', label: 'Alert within', default: 25, min: 1, max: 100, unit: 'miles' },
    { key: 'closeMiles', type: 'num', label: 'Alert again within', default: 10, min: 0, max: 50, unit: 'miles', help: '0 turns the second alert off.' },
    { key: 'clearMinutes', type: 'num', label: 'End the alert after no lightning for', default: 60, min: 15, max: 360, unit: 'minutes' },
    { key: 'maxFrameMinutes', type: 'num', label: 'Oldest lightning data to trust', default: 45, min: 20, max: 120, unit: 'minutes', help: 'With older data, the check counts as failed.' },
    { key: 'heatHours', type: 'num', label: 'Show satellite heat spots from the last', default: 24, min: 1, max: 48, unit: 'hours' },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];

/** near is null when nothing was seen, but only if state is ok. If unknown, near and checkedAt are from the last good check. */
export type LightningReply = {
  state: 'ok' | 'unknown' | 'off'; reason: string;
  /** End of the 15 minutes that the newest image covers. */
  time: number | null;
  near: { miles: number; bearing: number } | null; checkedAt: number | null; stale: boolean;
};
/** time is the moment to ask the image service for. missing names areas without a forecast for it. */
export type SmokeReply = { time: number; issued: number; frames: number; missing: string[]; stale: boolean };
export type HmsReply = { features: any[]; day: string; stale: boolean };
export type HeatSpot = { lat: number; lon: number; time: number; confidence: string; mw: number | null; daylight: boolean };
export type HeatReply = { spots: HeatSpot[]; newest: number; stale: boolean };

export const MILE = 1.609344;
export const LAG = 'This can be 15 to 30 minutes behind. Not a safety warning.';
/** The time on this computer's clock, with the date when it was not today. */
export const clock = (t: number, now: number) => {
  const d = new Date(t);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date(now).toDateString() ? time : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + time;
};
const POINTS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
/** A cell is 5 miles wide, so a distance below one mile means nothing more than "here". */
export const where = (n: { miles: number; bearing: number }) =>
  n.miles < 1 ? 'at or near your station' : 'about ' + Math.round(n.miles) + (Math.round(n.miles) === 1 ? ' mile ' : ' miles ') + POINTS[Math.round(n.bearing / 45) % 8];
/** The lightning line of the panel. */
export function lightningLine(r: LightningReply, miles: number, now: number): string {
  if (r.state === 'off') return 'Lightning: not checked. ' + r.reason + '.';
  if (r.state === 'unknown' || r.time === null) return 'Lightning: could not be checked' + (r.checkedAt ? ' since ' + clock(r.checkedAt, now) : '') + ' (' + (r.reason || 'no image time') + ')';
  return 'Lightning: ' + (r.near ? where(r.near) + ' at ' + clock(r.time, now) : 'no strikes seen within ' + miles + ' miles in the 15 minutes to ' + clock(r.time, now)) + '. ' + LAG;
}
