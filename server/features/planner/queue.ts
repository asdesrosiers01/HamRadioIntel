// WSPR.live allows 20 requests a minute for the whole app, and a week of reports is a heavy question.
export type Clock = { now(): number; sleep(ms: number): Promise<void> };
const real: Clock = { now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
export const GAP = 10000;
export const MOST_WAITING = 3;
const HOUR = 3600000;
const busy = () => Object.assign(new Error('Busy, try again in a minute'), { busy: true });

/** Runs one job at a time, with starts at least GAP apart. After a refusal nothing is asked for an hour, for any place. */
export function createQueue(clock: Clock = real) {
  let last = -Infinity;
  let waiting = 0;
  let blockedUntil = -Infinity;
  let tail: Promise<unknown> = Promise.resolve();
  const blocked = () => { if (clock.now() < blockedUntil) throw new Error('WSPR.live asked for a pause. It is tried again within an hour'); };
  return function run<T>(job: () => Promise<T>): Promise<T> {
    try { blocked(); if (waiting >= MOST_WAITING) throw busy(); } catch (e) { return Promise.reject(e); }
    waiting++;
    const mine = tail.then(async () => {
      try {
        blocked();
        const wait = last + GAP - clock.now();
        if (wait > 0) await clock.sleep(wait);
      } finally { waiting--; }
      last = clock.now();
      try { return await job(); } catch (e: any) {
        if (/HTTP (403|429)/.test(e?.message ?? '')) blockedUntil = clock.now() + HOUR;
        throw e;
      }
    });
    tail = mine.catch(() => {});
    return mine;
  };
}
