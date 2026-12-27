// Alerts: what a rule reports, and what the page shows. The engine is in server/notices/engine.ts.

export type Level = 'urgent' | 'notice' | 'list';
export type Finding = {
  /** Names the event. The same kind and key is the same alert, so keep it stable between checks. */
  key: string;
  /** A higher rank than before alerts again. The same or a lower rank updates silently. */
  rank: number;
  /** urgent and notice alert. list is only shown. */
  level: Level;
  title: string;
  body: string;
  /** Why this reached you, in one sentence. */
  why: string;
  source: string;
  observedAt: number;
  expiresAt: number;
  lat?: number; lon?: number; mhz?: number; mode?: string; url?: string;
};
export type Verdict =
  | { state: 'ok'; findings: Finding[] }
  /** Could not check. Never clears an alert and never starts one. Not the same as "nothing found". */
  | { state: 'unknown'; reason: string }
  | { state: 'off'; reason: string };
export type Rule = {
  kind: string;
  name: string;
  everySec: number;
  /** It reads only files of this computer, so it says nothing about the sources outside. */
  local?: true;
  on(): boolean;
  /** Minutes of good data without the finding before the alert ends. A finding that comes back within this time is the same alert. */
  clearMinutes(): number;
  maxPerHour?(): number;
  check(now: number, signal: AbortSignal): Promise<Verdict>;
};

export const KINDS: Record<string, { name: string; one: string; many: string }> = {
  weather: { name: 'Severe weather', one: 'weather alert', many: 'weather alerts' },
  lightning: { name: 'Lightning', one: 'lightning alert', many: 'lightning alerts' },
  dx: { name: 'Needed DX', one: 'needed station', many: 'needed stations' },
  flare: { name: 'Solar flares', one: 'flare alert', many: 'flare alerts' },
  aurora: { name: 'Aurora', one: 'aurora alert', many: 'aurora alerts' },
  balloon: { name: 'Balloons', one: 'balloon', many: 'balloons' },
  satellite: { name: 'Satellite passes', one: 'satellite pass', many: 'satellite passes' },
  net: { name: 'Nets', one: 'net', many: 'nets' },
  spotter: { name: 'Spotter outlook', one: 'spotter statement', many: 'spotter statements' },
};

export type Notice = Finding & {
  id: string;
  kind: string;
  firstAt: number;
  seenAt: number;
  /** Highest rank so far. */
  peak: number;
  /** Waiting to be shown, and what is holding it back. */
  due: boolean;
  batch: boolean;
  hold: 'muted' | 'quiet' | null;
  sentAt: number | null;
  dismissed: boolean;
  missedMs: number;
  /** Time of the last good check, when newer checks have failed. */
  unconfirmedSince: number | null;
  endedAt?: number;
  ended?: 'expired' | 'cleared' | 'off' | 'lost' | 'moved';
};
/** One pop-up: an alert, a summary of several, or a line for the extras. */
export type Popup = Pick<Finding, 'level' | 'title' | 'body' | 'lat' | 'lon' | 'url'> & { id: string; kind: string; sound?: boolean };
export type RuleStatus = { kind: string; name: string; local?: true; state: 'ok' | 'unknown' | 'off' | 'waiting'; /** Last try. */ checkedAt: number | null; /** Last good check. */ okAt: number | null; reason: string };
export type NoticesReply = { on: boolean; quiet: boolean; mutes: Record<string, number>; active: Notice[]; /** How many alerts still in force were dismissed. */ dismissed: number; history: Notice[]; rules: RuleStatus[] };

/** What to say when no alert is active. It never calls "could not check" or "not checked yet" all clear. */
export function noAlerts(rules: readonly RuleStatus[], dismissed: number, hm: (t: number) => string): string {
  const of = (state: RuleStatus['state']) => rules.filter((r) => r.state === state && !r.local);
  const [ok, failed, waiting] = [of('ok'), of('unknown'), of('waiting')];
  if (!ok.length) {
    if (waiting.length) return 'Checking…';
    if (failed.length) return 'No source outside this computer could be checked.';
    const own = rules.filter((r) => r.local && r.state === 'ok').map((r) => r.name);
    return own.length ? 'Nothing is being checked for alerts, except: ' + own.join(', ') + '.' : 'Nothing is being checked for alerts.';
  }
  // The oldest of the good checks, so the time holds for all of them.
  return 'No ' + (dismissed ? 'other ' : '') + 'active alerts' + (failed.length ? ' from the sources that could be read' : '') + '. Checked ' + hm(Math.min(...ok.map((r) => r.okAt!))) + '.'
    + (waiting.length ? ' Not checked yet: ' + waiting.map((r) => r.name).join(', ') + '.' : '');
}
