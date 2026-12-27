// Runs the alert rules on time, feeds the engine, saves its state, and tells the pages.
import { readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import type { NoticesReply, Popup, Rule, Verdict } from '../../shared/notices.ts';
import type { AlertSettings } from '../../shared/builtin.ts';
import { atomicWrite, DATA_DIR, parsePrivate } from '../cache.ts';
import { dismiss, emptyState, endAll, isQuiet, mute, ruleStatus, step, type EngineState, type Result } from './engine.ts';

export const TICK_MS = 15000;
/** Rules keep running this long after the last page closes. */
export const LINGER_MS = 10 * 60000;
const LATE_MS = 90000;
const CHECK_MS = 60000;
const SAVE_MS = 5 * 60000;

export type RunnerOptions = {
  rules: readonly Rule[];
  settings(): AlertSettings;
  /** When a page was last open; now if one is. */
  lastPageAt(): number;
  /** A reason why no rule can run yet, or null. */
  notReady(): string | null;
  push(event: string, data: unknown): void;
  file?: string;
  now?(): number;
  /** Only for tests. */
  checkMs?: number;
};

export function createRunner(o: RunnerOptions) {
  const target = o.file ?? path.join(DATA_DIR, 'notices.json');
  const clock = o.now ?? Date.now;
  const settings = () => ({ ...o.settings(), kinds: o.rules.map((r) => r.kind) });
  let state: EngineState = emptyState();
  let savedAt = 0;
  let lastTick = 0;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  /** Answers to questions asked before a sleep, a move or a change of settings are thrown away. */
  let epoch = 0;
  const lastRun = new Map<string, number>();
  const busy = new Map<string, AbortController>();

  async function load() {
    try {
      const s = parsePrivate(await readFile(target, 'utf8'));
      if (s?.v !== 1 || !Array.isArray(s.active) || !Array.isArray(s.history)) throw new Error('not in the expected form');
      const kinds = o.rules.map((r) => r.kind);
      state = { ...emptyState(), ...s, active: s.active.filter((n: any) => kinds.includes(n.kind)), checks: {} };
    } catch (e: any) {
      if (e.code === 'ENOENT') return;
      console.error('Saved alerts could not be read, so they start again: ' + e.message);
      await rename(target, target + '.broken').catch(() => {});
    }
  }

  // One change at a time. The state is saved before anything is shown, so a restart does not repeat it.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T,>(job: () => Promise<T>): Promise<T> => { const p = queue.then(job); queue = p.catch((e) => console.error('Alerts:', e)); return p; };
  async function commit(next: EngineState, popups: Popup[], changed: boolean) {
    state = next;
    const now = clock();
    if (changed || Math.abs(now - savedAt) > SAVE_MS) {
      savedAt = now;
      // A full disk must not silence a warning.
      await atomicWrite(target, JSON.stringify(state)).catch((e) => console.error('Alerts could not be saved: ' + e.message));
    }
    const { sound } = o.settings();
    for (const p of popups) o.push('notice', { ...p, sound });
    if (changed) o.push('notice-update', {});
  }
  const apply = (results: Result[], asked = epoch) => inTurn(async () => {
    if (stopped || asked !== epoch) return;
    const r = step(state, results, settings(), clock());
    await commit(r.state, r.popups, r.changed);
  });

  async function run(rule: Rule) {
    const asked = epoch;
    const ctl = new AbortController();
    busy.set(rule.kind, ctl);
    let timeout: NodeJS.Timeout | undefined;
    let verdict: Verdict;
    let clearMinutes = 0;
    let maxPerHour: number | undefined;
    try {
      const reason = o.notReady();
      if (reason) verdict = { state: 'off', reason };
      else if (!rule.on()) verdict = { state: 'off', reason: 'Turned off' };
      else {
        clearMinutes = rule.clearMinutes();
        maxPerHour = rule.maxPerHour?.();
        const late = new Promise<never>((_, fail) => { timeout = setTimeout(() => { ctl.abort(); fail(new Error('No answer within ' + Math.round((o.checkMs ?? CHECK_MS) / 1000) + ' seconds')); }, o.checkMs ?? CHECK_MS); });
        verdict = await Promise.race([rule.check(clock(), ctl.signal), late]);
        if (verdict?.state === 'ok' ? !Array.isArray(verdict.findings) : !['unknown', 'off'].includes(verdict?.state)) throw new Error('The check gave no result');
      }
    } catch (e: any) { verdict = { state: 'unknown', reason: e?.message || String(e) }; }
    clearTimeout(timeout);
    if (busy.get(rule.kind) === ctl) busy.delete(rule.kind);
    await apply([{ kind: rule.kind, verdict, clearMinutes, maxPerHour }], asked);
  }
  /** Forget when rules last ran, and ignore answers still on their way. */
  function refresh() {
    epoch++;
    for (const c of busy.values()) c.abort();
    busy.clear();
    lastRun.clear();
  }

  function tick(): Promise<unknown> {
    const now = clock();
    // A tick this late, or before the last one, means the computer slept or its clock was set.
    if (lastTick && (now - lastTick > TICK_MS + LATE_MS || now < lastTick - 5000)) refresh();
    lastTick = now;
    if (stopped) return Promise.resolve();
    if (!o.settings().on) {
      // Nothing checks them any more, so alerts left standing would never end.
      if (!state.active.length && !Object.keys(state.checks).length) return Promise.resolve();
      return inTurn(() => commit(endAll(state, 'off', now), [], true));
    }
    if (now - o.lastPageAt() > LINGER_MS) return Promise.resolve();
    const jobs: Promise<unknown>[] = [];
    for (const r of o.rules) {
      if (busy.has(r.kind) || now - (lastRun.get(r.kind) ?? -Infinity) < r.everySec * 1000) continue;
      lastRun.set(r.kind, now);
      jobs.push(run(r));
    }
    // Quiet hours and mutes end by the clock, without a new check.
    if (!jobs.length) jobs.push(apply([]));
    return Promise.all(jobs);
  }

  return {
    async start() {
      await load();
      if (stopped) return;
      timer = setInterval(() => { void tick(); }, TICK_MS);
      void tick();
    },
    stop() { stopped = true; clearInterval(timer); refresh(); },
    tick,
    /** Settings changed: check again soon. here is true when the station itself moved. */
    async changed(here: boolean) {
      refresh();
      if (here) await inTurn(async () => commit(endAll(state, 'moved', clock()), [], true));
      else o.push('notice-update', {});
      await tick();
    },
    status(): NoticesReply {
      const s = settings();
      const now = clock();
      return {
        on: s.on, quiet: isQuiet(s, now), mutes: Object.fromEntries(Object.entries(state.mutes).filter(([, until]) => until > now)),
        active: state.active.filter((n) => !n.dismissed), dismissed: state.active.filter((n) => n.dismissed && n.level !== 'list').length, history: state.history.slice(0, 100), rules: o.rules.map((r) => ({ ...(r.local ? { local: true as const } : {}), ...(s.on ? ruleStatus(state, r.kind, r.name) : { kind: r.kind, name: r.name, state: 'off', checkedAt: null, okAt: null, reason: 'All alerts are turned off' }) })),
      };
    },
    /** false if there is no such alert. */
    dismiss: (id: string) => inTurn(async () => {
      const next = dismiss(state, id);
      if (next) await commit(next, [], true);
      return !!next;
    }),
    /** false if there is no such kind. until is a time; 0 ends the mute. */
    mute: (kind: string, until: number) => inTurn(async () => {
      if (!o.rules.some((r) => r.kind === kind)) return false;
      const now = clock();
      await commit(mute(state, kind, until > now ? Math.min(until, now + 30 * 86400000) : 0), [], true);
      return true;
    }),
    test() {
      o.push('notice', { id: 'test-' + clock().toString(36), kind: 'test', level: 'notice', title: 'Test alert', body: 'Alerts reach this browser.', sound: o.settings().sound });
    },
  };
}
export type Runner = ReturnType<typeof createRunner>;
