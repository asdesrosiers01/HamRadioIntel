// Whether the Internet can be reached, learned only from requests that are made anyway. Nothing is probed.
import type { NetState } from '../../shared/net.ts';

const WINDOW = 10 * 60000;
/** One dead source is not a dead network, so this many different hosts must fail. */
const HOSTS = 3;

export function createNet() {
  let now: NetState = { state: 'unknown', lastOkAt: null };
  const failed = new Map<string, number>();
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
     * login page of a hotel network answers plain http in place of the real server.
     */
    seen(url: string, ok: boolean, t = Date.now()) {
      const u = new URL(url);
      if (u.protocol !== 'https:' || /^(localhost|127(\.\d+){3}|\[::1\])$/i.test(u.hostname)) return;
      if (ok) {
        failed.clear();
        now = { ...now, lastOkAt: t };
        become('online');
        return;
      }
      failed.set(u.hostname, t);
      for (const [h, at] of failed) if (t - at > WINDOW || at > t) failed.delete(h);
      if (failed.size >= HOSTS) become('offline');
    },
  };
}
export const net = createNet();
