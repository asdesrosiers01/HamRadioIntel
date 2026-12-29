// Whether the Internet can be reached, learned only from requests that are made anyway. Nothing is probed.
import type { NetState } from '../../shared/net.ts';

const WINDOW = 10 * 60000;
/**
 * One dead source is not a dead network. Nothing may have got through since the first failure, and the hosts that
 * failed must add up to three points, or to two over two minutes, for a page that asks for little. A host counts
 * one, or two when there was no way to it: its name could not be looked up or the network was not there.
 */
const ENOUGH = 3;
const FEW = 2;
const FEW_MS = 2 * 60000;
const NO_WAY = ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH'];

export function createNet() {
  let now: NetState = { state: 'unknown', lastOkAt: null };
  /** The first and the last failure of each host since the last reply. */
  const failed = new Map<string, { first: number; last: number; points: number }>();
  const listeners = new Set<(s: NetState, before: NetState['state']) => void>();
  const become = (state: NetState['state']) => {
    if (state === now.state) return;
    const before = now.state;
    now = { ...now, state };
    for (const f of listeners) try { f(now, before); } catch (e) { console.error('A listener for the network state failed', e); }
  };
  return {
    state: () => now,
    /** Returns a function that ends it. */
    onChange(f: (s: NetState, before: NetState['state']) => void): () => void { listeners.add(f); return () => { listeners.delete(f); }; },
    /**
     * ok: a reply came, whatever its status. Not ok: there was no reply at all. Only https counts, because the
     * login page of a hotel network answers plain http in place of the real server. e is what fetch threw.
     */
    seen(url: string, ok: boolean, e?: any, t = Date.now()) {
      const u = new URL(url);
      if (u.protocol !== 'https:' || /^(localhost|127(\.\d+){3}|\[::1\])$/i.test(u.hostname)) return;
      if (ok) {
        failed.clear();
        now = { ...now, lastOkAt: t };
        become('online');
        return;
      }
      failed.set(u.hostname, { first: failed.get(u.hostname)?.first ?? t, last: t, points: NO_WAY.includes(e?.cause?.code) ? 2 : 1 });
      for (const [h, f] of failed) if (t - f.last > WINDOW || f.first > t) failed.delete(h);
      const since = Math.min(...[...failed.values()].map((f) => f.first));
      const points = [...failed.values()].reduce((n, f) => n + f.points, 0);
      if (points >= ENOUGH || (points >= FEW && t - since >= FEW_MS)) become('offline');
    },
  };
}
export const net = createNet();
