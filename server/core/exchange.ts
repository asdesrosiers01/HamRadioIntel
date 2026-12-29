// The one place where features share things, so that they never import each other.
import { EventEmitter } from 'node:events';
import type { NetLine } from '../../shared/emergency.ts';
import type { ReachReply } from '../../shared/reach.ts';

/**
 * 'log'     the logbook changed: { added, updated, total }
 * 'decode'  WSJT-X decoded a signal: Decode from server/links/wsjtx.ts
 * 'page'    a page opened its live stream
 */
export const bus = new EventEmitter();
bus.setMaxListeners(50);
// A listener that throws must not stop the others or the part that raised the event.
bus.emit = (name: string | symbol, ...args: unknown[]) => {
  const all = bus.rawListeners(name);
  for (const f of all) try { f.apply(bus, args); } catch (e) { console.error('Listener for ' + String(name) + ' failed:', e); }
  return all.length > 0;
};

export type BalloonFix = {
  id: string; lat: number; lon: number; altM: number | null; climbMs: number | null; time: number;
  strength: 'likely' | 'possible'; heard: 'radio' | 'internet'; comment: string;
};
/**
 * No balloons and "could not listen" must not look the same, so the state comes with the list:
 * ok       every APRS source that is turned on is connected, and has been long enough to hear a balloon
 * unknown  turned on, but one of them is not connected, or only just is
 * off      turned off, or not there at all
 * fixes holds what was heard so far in every state. reason is for the user, and empty when ok.
 */
export type BalloonReport = { state: 'ok' | 'unknown' | 'off'; reason: string; fixes: BalloonFix[] };
/** Functions that one feature provides and another reads. The provider replaces the default when its module loads. */
export const exchange: {
  aprsBalloons: () => BalloonReport;
  /** The user's nets from now to 24 hours on, and those that meet only when activated. Throws if the list cannot be read. */
  nets: (now: number) => Promise<NetLine[]>;
  /** Repeaters near the station with an estimate for each. */
  reach: () => Promise<ReachReply>;
} = {
  aprsBalloons: () => ({ state: 'off', reason: 'APRS is not available', fixes: [] }),
  nets: async () => [],
  reach: async () => { throw new Error('The repeater list is not available'); },
};

let pages = 0;
let last = 0;
export const pageOpened = () => { pages++; last = Date.now(); bus.emit('page'); };
export const pageClosed = () => { pages--; last = Date.now(); };
/** How many pages are listening now. */
export const pagesOpen = () => pages;
/** Time a page was last open: now if one is, 0 if none has been. */
export const lastPageAt = () => (pages ? Date.now() : last);
