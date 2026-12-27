// What was heard, in memory only. Radio and Internet are kept apart: an Internet copy never makes or ends a radio mark.
import type { AprsMessage, AprsObject, AprsReply, AprsStation, Heard, Settings, Weather } from '../../../shared/features/aprs.ts';
import type { BalloonFix } from '../../core/exchange.ts';
import { isPrivate, kindOf, parseLine, parsePayload, type Fix, type Hop, type Packet, type Report } from './parse.ts';

const DUPLICATE_MS = 30000;
const MAX_SEEN = 10000;
const MAX_MESSAGES = 200;
const BEST: Heard[] = ['direct', 'via', 'relayed'];

type Entry = {
  id: string; from: string; fix: Fix | null; fixAt: number; weather: Weather | null; status: string;
  radio: Partial<Record<Heard, { at: number; via: string }>>; internetAt: number; gate: string; packets: number; last: number;
  height: { altM: number; at: number } | null; climbMs: number | null;
};
/** How a packet came. */
type Route = { medium: 'radio'; heard: Heard; via: string } | { medium: 'internet'; gate: string };
export type Limits = Pick<Settings, 'heardMinutes' | 'dropHours' | 'maxStations' | 'showMessages'>;

const base = (call: string) => call.split('-')[0].toUpperCase();
const isAlias = (call: string) => /^(WIDE|TRACE)\d?$/.test(base(call));
/** How a packet from the receiver came, by the digipeaters that marked it as repeated. */
export function radioRoute(path: Hop[]): { heard: 'direct' | 'via'; via: string } {
  const used = path.filter((h) => h.used).map((h) => h.call);
  const last = used.at(-1);
  if (!last) return { heard: 'direct', via: '' };
  if (!isAlias(last)) return { heard: 'via', via: 'via ' + last };
  const before = used.at(-2);
  return { heard: 'via', via: before && !isAlias(before) ? 'probably via ' + before : 'via an unnamed digipeater' };
}
/** Who passed a packet from the air to the Internet, by the q part that servers add to the path. */
export function gateOf(path: Hop[], own: string): string {
  const i = path.findIndex((h) => /^qA[RrOo]$/.test(h.call));
  const gate = i < 0 ? undefined : path[i + 1]?.call;
  return !gate ? '' : base(gate) === base(own) ? 'gated by your station' : 'gated by ' + gate;
}

export function createStore(limits: () => Limits, own: () => string) {
  const stations = new Map<string, Entry>();
  const objects = new Map<string, Entry>();
  const seen = new Map<string, { at: number; internet: boolean; radio: Heard | null }>();
  let messages: AprsMessage[] = [];
  let counts = { parsed: 0, ignored: 0 };

  /** The entry, moved to the newest end, so that the first is always the oldest. */
  const touch = (map: Map<string, Entry>, id: string, from: string, now: number): Entry => {
    let e = map.get(id);
    // The radio mark of an object is about its sender, so a new sender starts afresh.
    if (!e || e.from !== from) e = { id, from, fix: null, fixAt: 0, weather: null, status: '', radio: {}, internetAt: 0, gate: '', packets: 0, last: now, height: null, climbMs: null };
    map.delete(id);
    map.set(id, e);
    e.last = now;
    while (map.size > limits().maxStations) map.delete(map.keys().next().value!);
    return e;
  };
  const mark = (e: Entry, r: Route, now: number) => {
    if (r.medium === 'radio') e.radio[r.heard] = { at: now, via: r.via };
    else { e.internetAt = now; e.gate = r.gate; }
  };
  const move = (e: Entry, fix: Fix, now: number) => {
    e.fix = fix;
    e.fixAt = now;
    if (fix.weather) e.weather = fix.weather;
    if (fix.altM === null) return;
    const s = e.height ? (now - e.height.at) / 1000 : 0;
    // Packets that were held up can arrive together, which would give a rate that is far too high.
    if (e.height && s >= 0 && s < 20) return;
    const climb = e.height && s > 0 && s < 900 ? (fix.altM - e.height.altM) / s : null;
    e.climbMs = climb !== null && Math.abs(climb) < 80 ? Math.round(climb * 10) / 10 : null;
    e.height = { altM: fix.altM, at: now };
  };

  function keep(p: Packet, r: Route, now: number) {
    const key = [p.source, base(p.dest), p.payload.toString('latin1')].join('\n');
    for (const [k, v] of seen) { if (now >= v.at && now - v.at <= DUPLICATE_MS) break; seen.delete(k); }
    const dup = seen.get(key);
    // A copy that came the other way, or in a better way, adds only how it was heard.
    if (dup && (r.medium === 'internet' ? dup.internet : dup.radio && BEST.indexOf(r.heard) >= BEST.indexOf(dup.radio))) return;
    const report = parsePayload(p);
    if (dup) { if (r.medium === 'internet') dup.internet = true; else dup.radio = r.heard; } else {
      counts[report ? 'parsed' : 'ignored']++;
      seen.set(key, { at: now, internet: r.medium === 'internet', radio: r.medium === 'radio' ? r.heard : null });
      if (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value!);
    }
    if (report) apply(p, report, r, now, !!dup);
  }
  function apply(p: Packet, report: Report, r: Route, now: number, copy: boolean) {
    if (report.type === 'message' && !copy && limits().showMessages) messages = [{ time: now, from: p.source, to: report.to, text: report.text }, ...messages].slice(0, MAX_MESSAGES);
    if (report.type === 'object') {
      const old = objects.get(report.name);
      // Anyone can send any name on the Internet. What the receiver heard stays until its sender or the air says otherwise.
      if (r.medium === 'internet' && old && old.from !== p.source && BEST.some((h) => old.radio[h] && now - old.radio[h].at <= limits().heardMinutes * 60000)) return;
      if (report.killed) objects.delete(report.name);
      // A late copy must not bring back an object that was removed or has a new sender.
      else if (!copy || objects.get(report.name)?.from === p.source) {
        const o = touch(objects, report.name, p.source, now);
        mark(o, r, now);
        if (!copy) { o.packets++; move(o, report.fix, now); }
      }
    }
    // On the Internet, a sender of objects or messages is not by itself a station to show.
    if (r.medium === 'internet' && (report.type === 'object' || report.type === 'message')) return;
    const e = touch(stations, p.source, p.source, now);
    mark(e, r, now);
    if (copy) return;
    e.packets++;
    if (report.type === 'position') move(e, report.fix, now);
    else if (report.type === 'weather') e.weather = report.weather;
    else if (report.type === 'status') e.status = report.text;
  }

  const prune = (now: number) => {
    const { dropHours, maxStations, showMessages } = limits();
    for (const map of [stations, objects]) {
      for (const [k, e] of map) if (now - e.last > dropHours * 3600000) map.delete(k);
      while (map.size > maxStations) map.delete(map.keys().next().value!);
    }
    messages = showMessages ? messages.filter((m) => now - m.time <= dropHours * 3600000) : [];
  };
  const show = (e: Entry, now: number): AprsStation => {
    // The best way it was heard lately, with the time of that way, not of a lesser one.
    const heard = BEST.find((h) => e.radio[h] && now - e.radio[h].at <= limits().heardMinutes * 60000) ?? null;
    const m = heard && e.radio[heard]!;
    const f = e.fix;
    return {
      call: e.id, lat: f?.lat ?? null, lon: f?.lon ?? null, positionAt: e.fixAt || null, ambiguityKm: f?.ambiguityKm ?? 0, symbol: f?.symbol ?? '', kind: f ? kindOf(f.symbol) : e.weather ? 'weather' : 'other',
      comment: f?.comment ?? '', status: e.status, course: f?.course ?? null, speedKt: f?.speedKt ?? null, altM: f?.altM ?? null, rangeKm: f?.rangeKm ?? null, weather: e.weather,
      radioAt: m ? m.at : null, internetAt: e.internetAt || null, heard, via: m ? m.via : '', gate: e.gate, packets: e.packets,
    };
  };

  return {
    prune,
    /** Takes one packet from either link. */
    add(p: Packet, medium: 'radio' | 'internet', now = Date.now()) {
      if (isPrivate(p)) { counts.ignored++; return; }
      const r: Route = medium === 'radio' ? { medium, ...radioRoute(p.path) } : { medium, gate: gateOf(p.path, own()) };
      if (p.payload[0] !== 0x7d) return keep(p, r, now);
      // Third-party: one station passes on the packet of another. Only the one that sent it was heard.
      const inner = parseLine(p.payload.subarray(1));
      if (!inner || inner.payload[0] === 0x7d) { counts.ignored++; return; }
      if (medium === 'radio') mark(touch(stations, p.source, p.source, now), r, now);
      const by = 'relayed by ' + p.source;
      keep(inner, medium === 'radio' ? { medium, heard: 'relayed', via: by } : { medium, gate: by }, now);
    },
    /** Counts something that was not an APRS packet. */
    ignore() { counts.ignored++; },
    clear() { stations.clear(); objects.clear(); seen.clear(); messages = []; counts = { parsed: 0, ignored: 0 }; },
    sizes: () => ({ stations: stations.size, objects: objects.size, seen: seen.size, messages: messages.length }),
    report(now = Date.now()): AprsReply {
      prune(now);
      const newest = (m: Map<string, Entry>) => [...m.values()].reverse();
      return {
        stations: newest(stations).map((e) => show(e, now)),
        objects: newest(objects).map((e): AprsObject => ({ ...show(e, now), from: e.from })),
        messages, counts: { ...counts },
      };
    },
    balloons(now = Date.now()): BalloonFix[] {
      prune(now);
      const out: BalloonFix[] = [];
      for (const map of [stations, objects]) for (const e of map.values()) {
        const f = e.fix;
        // Rockets use the balloon letter of the other table.
        if (!f || f.symbol === '\\O') continue;
        const strength = f.symbol === '/O' ? 'likely' : e.id.endsWith('-11') && ((f.altM ?? 0) > 1500 || (e.climbMs ?? 0) > 1) ? 'possible' : null;
        if (!strength) continue;
        const { heard } = show(e, now);
        // For an object only its sender was heard, so radio is said only when there was no Internet copy.
        const radio = !e.internetAt || (map === stations && (heard === 'direct' || heard === 'via'));
        out.push({ id: e.id, lat: f.lat, lon: f.lon, altM: f.altM, climbMs: e.climbMs, time: e.fixAt, strength, heard: radio ? 'radio' : 'internet', comment: map === objects ? ['Reported by ' + e.from, f.comment].filter(Boolean).join('. ') : f.comment });
      }
      return out;
    },
  };
}
