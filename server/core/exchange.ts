// The one place where features share things, so that they never import each other.
import { EventEmitter } from 'node:events';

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
/** Functions that one feature provides and another reads. The provider replaces the default. */
export const exchange: { aprsBalloons: () => BalloonFix[] } = { aprsBalloons: () => [] };

let pages = 0;
let last = 0;
export const pageOpened = () => { pages++; last = Date.now(); bus.emit('page'); };
export const pageClosed = () => { pages--; last = Date.now(); };
/** How many pages are listening now. */
export const pagesOpen = () => pages;
/** Time a page was last open: now if one is, 0 if none has been. */
export const lastPageAt = () => (pages ? Date.now() : last);
