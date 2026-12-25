// The alert engine: takes what the rules found and decides what to show, and when. It is pure: the same
// input always gives the same output, and it reads no clock, file or setting of its own.
import type { Finding, Notice, Popup, RuleStatus, Verdict } from '../../shared/notices.ts';
import { KINDS } from '../../shared/notices.ts';

const HOUR = 3600000;
const DAY = 24 * HOUR;
/** These are never limited by count, and alert even on the very first check. */
const NEVER_LIMITED = ['weather', 'lightning'];
const HISTORY = 500;
const HISTORY_MS = 30 * DAY;
const MAX_ACTIVE = 1000;
/** How long a summary waits for slow rules after the start, or after quiet hours end. */
const SUMMARY_WAIT = 3 * 60000;
/** A held alert goes into a summary only if its last good check is this recent. */
const SUMMARY_AGE = 20 * 60000;
/** Stands for no end. Infinity would turn into null in the saved file. */
const NO_END = 8.64e15;

export type EngineSettings = {
  on: boolean; quietOn: boolean; quietFrom: string; quietTo: string; through: readonly string[]; maxPerHour: number;
  /** Kinds of every rule that runs. */
  kinds: readonly string[];
  /** Only for tests. The default is the clock of this computer. */
  timeZone?: string;
};
export type Result = { kind: string; verdict: Verdict; clearMinutes: number; maxPerHour?: number };
type Check = { state: 'ok' | 'unknown' | 'off'; at: number; okAt: number | null; reason: string; maxPerHour?: number };
export type EngineState = {
  v: 1;
  active: Notice[];
  /** Newest first. */
  history: Notice[];
  mutes: Record<string, number>;
  /** What was shown in the last hour. */
  sent: { at: number; kind: string }[];
  /** The line that stands for extra alerts, for an hour after it was shown. */
  more: { at: number; counts: Record<string, number> } | null;
  /** Kinds that have been checked at least once. */
  seen: string[];
  checks: Record<string, Check>;
  /** Since when it has not been quiet hours. null during quiet hours. */
  awakeAt: number | null;
  n: number;
};
export const emptyState = (): EngineState => ({ v: 1, active: [], history: [], mutes: {}, sent: [], more: null, seen: [], checks: {}, awakeAt: null, n: 0 });

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
export function isQuiet(s: Pick<EngineSettings, 'quietOn' | 'quietFrom' | 'quietTo' | 'timeZone'>, now: number): boolean {
  const from = minutes(s.quietFrom);
  const to = minutes(s.quietTo);
  if (!s.quietOn || from === to) return false;
  // Reading the wall clock at each step, instead of adding hours, is what makes clock changes harmless.
  const m = minutes(new Date(now).toLocaleTimeString('en-GB', { timeZone: s.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  return from < to ? m >= from && m < to : m >= from || m < to;
}

const plural = (kind: string, n: number) => { const k = KINDS[kind]; return n + ' more ' + (k ? (n === 1 ? k.one : k.many) : kind); };
const popup = (n: Notice): Popup => ({ id: n.id, kind: n.kind, level: n.level, title: n.title, body: n.body, lat: n.lat, lon: n.lon, url: n.url });
const byWeight = (a: Notice, b: Notice) => Number(b.level === 'urgent') - Number(a.level === 'urgent') || b.rank - a.rank || a.firstAt - b.firstAt;
/** Everything a page would draw differently. */
const picture = (s: EngineState) => JSON.stringify([
  s.active.map((n) => [n.id, n.rank, n.level, n.title, n.body, n.due, n.hold, n.dismissed, n.unconfirmedSince, n.expiresAt]), s.history[0]?.id, s.history.length, s.mutes,
  Object.entries(s.checks).map(([k, c]) => [k, c.state, c.reason]), s.seen.length, s.awakeAt === null,
]);

export function step(before: EngineState, results: readonly Result[], s: EngineSettings, now: number): { state: EngineState; popups: Popup[]; changed: boolean } {
  const st = structuredClone(before);
  const quiet = isQuiet(s, now);
  if (quiet) st.awakeAt = null; else st.awakeAt ??= now;
  const end = (n: Notice, why: Notice['ended']) => {
    st.active = st.active.filter((x) => x !== n);
    st.history.unshift({ ...n, due: false, hold: null, endedAt: now, ended: why });
  };

  for (const r of results) {
    const was = st.checks[r.kind];
    const v = r.verdict;
    const mine = st.active.filter((n) => n.kind === r.kind);
    if (v.state === 'off') {
      for (const n of mine) end(n, 'off');
      st.checks[r.kind] = { state: 'off', at: now, okAt: was?.okAt ?? null, reason: v.reason };
      continue;
    }
    if (v.state === 'unknown') {
      // Not knowing is not the same as clear: keep every alert, and say since when it is unconfirmed.
      for (const n of mine) {
        n.unconfirmedSince ??= was?.okAt ?? n.seenAt;
        if (now - n.expiresAt > DAY) end(n, 'lost');
      }
      st.checks[r.kind] = { state: 'unknown', at: now, okAt: was?.okAt ?? null, reason: v.reason, maxPerHour: r.maxPerHour };
      continue;
    }
    // Only time between two good checks counts as time without the finding.
    const gap = was?.state === 'ok' ? Math.max(0, now - was.at) : 0;
    const clear = r.clearMinutes * 60000;
    const first = !st.seen.includes(r.kind);
    if (first) st.seen.push(r.kind);
    const found = new Map<string, Finding>();
    for (const f of v.findings) if (f.expiresAt > now && !(found.get(f.key)! && found.get(f.key)!.rank >= f.rank)) found.set(f.key, { ...f, expiresAt: Math.min(f.expiresAt, NO_END) });
    for (const f of found.values()) {
      let n = mine.find((x) => x.key === f.key);
      if (!n) {
        // Back within the clearing time: the same alert, not a new one.
        const i = st.history.findIndex((x) => x.kind === r.kind && x.key === f.key);
        if (i >= 0 && st.history[i].ended !== 'moved' && now - st.history[i].seenAt < clear) {
          const { endedAt, ended, ...old } = st.history.splice(i, 1)[0];
          n = old;
          st.active.push(n);
        }
      }
      if (n) {
        const listed = n.level === 'list';
        const up = f.rank > n.peak;
        for (const k of ['lat', 'lon', 'mhz', 'mode', 'url'] as const) delete n[k];
        Object.assign(n, f, { seenAt: now, peak: Math.max(n.peak, f.rank), missedMs: 0, unconfirmedSince: null });
        if (f.level === 'list') n.due = false;
        else if (up || (listed && n.sentAt === null)) { n.due = true; n.dismissed = false; }
      } else {
        st.active.push({
          ...f, id: r.kind + '-' + now.toString(36) + '-' + (st.n++).toString(36), kind: r.kind, firstAt: now, seenAt: now, peak: f.rank, due: f.level !== 'list',
          batch: first && !NEVER_LIMITED.includes(r.kind), hold: null, sentAt: null, dismissed: false, missedMs: 0, unconfirmedSince: null,
        });
      }
    }
    for (const n of mine) {
      if (found.has(n.key)) continue;
      n.unconfirmedSince = null;
      n.missedMs += gap;
      if (now >= n.expiresAt) end(n, 'expired'); else if (n.missedMs >= clear) end(n, 'cleared');
    }
    st.checks[r.kind] = { state: 'ok', at: now, okAt: now, reason: '', maxPerHour: r.maxPerHour };
  }

  // What may be shown now: mutes first, then quiet hours, then the limits.
  for (const [k, until] of Object.entries(st.mutes)) if (until <= now) delete st.mutes[k];
  st.sent = st.sent.filter((x) => now - x.at < HOUR);
  if (st.more && now - st.more.at >= HOUR) st.more = null;
  const ready: Notice[] = [];
  for (const n of st.active) {
    n.hold = null;
    if (!n.due) continue;
    if (n.dismissed || !s.on) { n.due = false; continue; }
    if (st.mutes[n.kind]) { n.hold = 'muted'; continue; }
    if (quiet && !s.through.includes(n.kind)) { n.hold = 'quiet'; n.batch = true; continue; }
    if (n.unconfirmedSince === null) ready.push(n);
  }
  const popups: Popup[] = [];
  const shown = (n: Notice) => { n.due = n.batch = false; n.sentAt = now; };

  let one: Notice[] = ready.filter((n) => !n.batch);
  const together = ready.filter((n) => n.batch && now - (st.checks[n.kind]?.okAt ?? 0) < SUMMARY_AGE);
  const awake = st.awakeAt ?? now;
  if (together.length && (quiet || now - awake >= SUMMARY_WAIT || s.kinds.every((k) => (st.checks[k]?.at ?? 0) >= awake))) {
    if (together.length === 1) one.push(together[0]);
    else {
      together.sort(byWeight);
      popups.push({
        id: 'summary-' + now.toString(36), kind: 'summary', level: together.some((n) => n.level === 'urgent') ? 'urgent' : 'notice', title: together.length + ' active alerts',
        body: [...together.slice(0, 5).map((n) => n.title), ...(together.length > 5 ? ['and ' + (together.length - 5) + ' more'] : [])].join('\n'),
      });
      st.sent.push({ at: now, kind: 'summary' });
      together.forEach(shown);
    }
  }

  const extra: Record<string, number> = {};
  one = one.sort(byWeight);
  for (const n of one) {
    shown(n);
    const limited = !NEVER_LIMITED.includes(n.kind);
    const max = st.checks[n.kind]?.maxPerHour ?? Infinity;
    if (limited && (st.sent.filter((x) => x.kind === n.kind).length >= max || st.sent.filter((x) => !NEVER_LIMITED.includes(x.kind)).length >= s.maxPerHour)) {
      extra[n.kind] = (extra[n.kind] ?? 0) + 1;
      continue;
    }
    popups.push(popup(n));
    st.sent.push({ at: now, kind: n.kind });
  }
  if (Object.keys(extra).length) {
    const told = st.more;
    const counts = { ...told?.counts };
    for (const [k, c] of Object.entries(extra)) counts[k] = (counts[k] ?? 0) + c;
    st.more = { at: told?.at ?? now, counts };
    // One line an hour. Later extras only raise the count on the Alerts button.
    if (!told) popups.push({ id: 'more-' + now.toString(36), kind: 'more', level: 'notice', title: Object.entries(counts).map(([k, c]) => plural(k, c)).join(', '), body: 'See the Now tab.' });
  }

  st.history = st.history.filter((n) => now - (n.endedAt ?? 0) < HISTORY_MS).slice(0, HISTORY);
  if (st.active.length > MAX_ACTIVE) st.active = st.active.sort((a, b) => Number(a.level === 'list') - Number(b.level === 'list') || b.firstAt - a.firstAt).slice(0, MAX_ACTIVE);
  return { state: st, popups, changed: popups.length > 0 || picture(before) !== picture(st) };
}

export function dismiss(before: EngineState, id: string): EngineState | null {
  if (!before.active.some((n) => n.id === id)) return null;
  return { ...before, active: before.active.map((n) => (n.id === id ? { ...n, dismissed: true, due: false, hold: null } : n)) };
}
/** until 0 ends a mute. */
export const mute = (before: EngineState, kind: string, until: number): EngineState => {
  const { [kind]: _, ...rest } = before.mutes;
  return { ...before, mutes: until > 0 ? { ...rest, [kind]: until } : rest };
};
/** End every alert: the station moved, so nothing found for the old place holds, or all alerts were turned off. */
export const endAll = (before: EngineState, ended: 'moved' | 'off', now: number): EngineState => ({
  ...before, active: [], checks: {}, history: [...before.active.map((n): Notice => ({ ...n, due: false, hold: null, endedAt: now, ended })), ...before.history].slice(0, HISTORY),
});
export const ruleStatus = (st: EngineState, kind: string, name: string): RuleStatus => {
  const c = st.checks[kind];
  return { kind, name, state: c?.state ?? 'waiting', checkedAt: c?.at ?? null, okAt: c?.okAt ?? null, reason: c?.reason ?? '' };
};
