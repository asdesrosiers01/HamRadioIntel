// APRS, receive only: from the Internet and from a local receiver.
import { LINKS, type Settings } from '../../../shared/features/aprs.ts';
import { isConfigured, publicLocation, section, station } from '../../config.ts';
import { exchange, type BalloonReport } from '../../core/exchange.ts';
import type { ServerFeature } from '../../core/feature.ts';
import { parseAx25 } from './ax25.ts';
import { internetLink } from './internet.ts';
import { kissLink } from './kiss.ts';
import { parseLine } from './parse.ts';
import { createStore } from './store.ts';

const settings = () => section<Settings>('aprs');
const store = createStore(settings, () => station().callsign);
/** Since when each link has been up, or 0. */
const upSince = { internet: 0, kiss: 0 };
/** Many trackers send every minute or two, so by then a balloon in range should have been heard. */
const SETTLE_MS = 5 * 60000;

/** Whether the links that are on could have heard a balloon. */
export function listening(on: { internet: boolean; kiss: boolean }, up: { internet: number; kiss: number }, now: number): Pick<BalloonReport, 'state' | 'reason'> {
  const used = (['internet', 'kiss'] as const).filter((k) => on[k]);
  if (!used.length) return { state: 'off', reason: 'APRS is off. Turn it on under Setup' };
  const down = used.find((k) => !up[k]);
  if (down) return { state: 'unknown', reason: LINKS[down] + ' is not connected' };
  const recent = used.find((k) => now - up[k] < SETTLE_MS);
  return recent ? { state: 'unknown', reason: LINKS[recent] + ' connected less than 5 minutes ago' } : { state: 'ok', reason: '' };
}
exchange.aprsBalloons = () => {
  if (!isConfigured()) return { state: 'off', reason: 'Enter your station under Setup first', fixes: [] };
  const s = settings();
  return { ...listening({ internet: s.isOn, kiss: s.kissOn }, upSince, Date.now()), fixes: store.balloons() };
};

export const feature: ServerFeature = {
  id: 'aprs',
  sections: ['aprs.isOn', 'aprs.server', 'aprs.isPort', 'aprs.ssid', 'aprs.radiusKm', 'aprs.kissOn', 'aprs.kissHost', 'aprs.kissPort'],
  needs: ['callsign', 'location'],
  routes(r) { r.get('aprs', () => {
    const s = settings();
    const down = (['internet', 'kiss'] as const).filter((k) => (k === 'internet' ? s.isOn : s.kissOn) && !upSince[k]).map((k) => LINKS[k]);
    return { ...store.report(), down };
  }); },
  start() {
    const s = settings();
    if (!s.isOn && !s.kissOn) return store.clear();
    const stops: (() => void)[] = [];
    if (s.isOn) stops.push(internetLink({
      server: s.server, port: s.isPort, callsign: station().callsign, ssid: s.ssid, radiusKm: s.radiusKm, at: publicLocation(),
      line: (l) => { const p = parseLine(l); if (p) store.add(p, 'internet'); else store.ignore(); },
      up: (at) => { upSince.internet = at; },
    }));
    if (s.kissOn) stops.push(kissLink({
      host: s.kissHost, port: s.kissPort,
      frame: (f) => { const p = parseAx25(f); if (p) store.add(p, 'radio'); else store.ignore(); return !!p; },
      up: (at) => { upSince.kiss = at; },
    }));
    const timer = setInterval(() => store.prune(Date.now()), 60000);
    return () => { clearInterval(timer); for (const stop of stops) stop(); };
  },
};
