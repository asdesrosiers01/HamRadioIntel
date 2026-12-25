// Keeps one connection alive: connects, reconnects with growing delays, and reports its state.
import { setLink, type LinkState } from './links.ts';

/** Throw this from open() when trying again cannot help. The link stays blocked until its settings change. */
export class Blocked extends Error {}

export type LinkApi = {
  /** The connection works. Say more with detail, or pass 'listening' or 'quiet' instead of 'connected'. */
  up(detail?: string, state?: LinkState): void;
  /** Something arrived. Restarts the silence timer. */
  alive(): void;
};
export type Supervised = {
  name: string;
  /** Shortest and longest delay before trying again. */
  minMs: number;
  maxMs: number;
  /** Reconnect after this long without alive(). Leave out where silence is normal. */
  silenceMs?: number;
  /** Connect, call api.up(), and resolve or reject when the connection ends. Close it when signal aborts. */
  open(signal: AbortSignal, api: LinkApi): Promise<void> | void;
};
const STABLE_MS = 60000;

/** Starts now. Returns a function that stops the link for good. */
export function supervise(o: Supervised): () => void {
  let stopped = false;
  let delay = o.minMs;
  let current: AbortController | null = null;
  let retry: NodeJS.Timeout | undefined;

  const attempt = async () => {
    const ctl = (current = new AbortController());
    const mine = () => !stopped && current === ctl;
    let silence: NodeJS.Timeout | undefined;
    let stable: NodeJS.Timeout | undefined;
    const alive = () => {
      if (!o.silenceMs || !mine()) return;
      clearTimeout(silence);
      silence = setTimeout(() => ctl.abort(new Error('Nothing heard for ' + Math.round(o.silenceMs! / 1000) + ' seconds')), o.silenceMs);
    };
    const up = (detail?: string, state: LinkState = 'connected') => {
      if (!mine()) return;
      setLink(o.name, state, detail);
      // A link that drops at once must not reset the delay.
      stable ??= setTimeout(() => { delay = o.minMs; }, STABLE_MS);
      alive();
    };
    setLink(o.name, 'connecting');
    let why = 'Disconnected';
    let blocked = false;
    const aborted = new Promise<never>((_, fail) => ctl.signal.addEventListener('abort', () => fail(ctl.signal.reason), { once: true }));
    try {
      await Promise.race([(async () => o.open(ctl.signal, { up, alive }))(), aborted]);
    } catch (e: any) {
      why = e?.message || String(e);
      blocked = e instanceof Blocked;
    }
    clearTimeout(silence);
    clearTimeout(stable);
    if (!mine()) return;
    // From here on, anything the old attempt still does is ignored.
    current = null;
    ctl.abort(new Error('Ended'));
    if (blocked) return setLink(o.name, 'blocked', why);
    const wait = Math.min(o.maxMs, Math.max(o.minMs, delay * (0.85 + 0.3 * Math.random())));
    delay = Math.min(o.maxMs, delay * 2);
    setLink(o.name, 'waiting', why + '. Trying again in ' + Math.max(1, Math.round(wait / 1000)) + ' s.');
    retry = setTimeout(attempt, wait);
  };
  void attempt();
  return () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(retry);
    current?.abort(new Error('Stopped'));
    setLink(o.name, 'off');
  };
}
