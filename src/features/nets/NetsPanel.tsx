// Which of the user's nets are on or coming, by schedule.
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { channel, next, onNow, wall, type Net, type NetsReply, type Session } from '../../../shared/nets.ts';
import { api, onLive, useNow } from '../../store.ts';
import { TuneButton } from '../privileges/TuneButton.tsx';

// --- The list, shared by the panels -----------------------------------------------------------------
type Held = { data: NetsReply | null; error: string };
let held: Held = { data: null, error: '' };
const subs = new Set<() => void>();
let asked = 0;
const hold = (h: Held) => { held = h; subs.forEach((f) => f()); };
/** Take over a reply. Answers to earlier questions are then ignored. */
export const setNets = (data: NetsReply) => { asked++; hold({ data, error: '' }); };
export async function loadNets(): Promise<void> {
  const mine = ++asked;
  try { const data = await api<NetsReply>('nets'); if (mine === asked) hold({ data, error: '' }); } catch (e: any) { if (mine === asked) hold({ ...held, error: e.message }); }
}
onLive('nets', () => { if (subs.size) void loadNets(); });
onLive('open', () => { if (subs.size) void loadNets(); });
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export function useNets(): Held {
  useEffect(() => { void loadNets(); }, []);
  return useSyncExternalStore(subscribe, () => held);
}

// --- Times ------------------------------------------------------------------------------------------
const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const day = (t: number, now: number) => (new Date(t).toDateString() === new Date(now).toDateString() ? '' : new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' ');
/** The local time, and the time where the net is run if that differs. */
const when = (net: Net, s: Session, now: number) => {
  const there = wall(net.tz, s.start);
  const d = new Date(s.start);
  const same = there === Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
  return day(s.start, now) + hm(s.start) + ' to ' + hm(s.end) + (same ? '' : ' your time (' + new Date(there).toISOString().slice(11, 16) + ' ' + net.tz + ')');
};
type Item = { net: Net; s: Session };
function useSchedule(nets: readonly Net[] | undefined) {
  const now = useNow(15000);
  return useMemo(() => {
    const pick = (f: (n: Net, t: number) => Session | null): Item[] => (nets ?? []).flatMap((net) => { const s = f(net, now); return s ? [{ net, s }] : []; }).sort((a, b) => a.s.start - b.s.start);
    return { now, on: pick(onNow), coming: pick(next) };
  }, [nets, now]);
}

function Row({ net, time }: { net: Net; time?: string }) {
  const line = channel(net);
  return <li>
    <div className="row"><b>{net.name}</b><small>{net.type}</small></div>
    {time ? <div>{time}</div> : null}
    {line ? <div className="freq">{line}</div> : null}
    {net.notes ? <p className="dim nets-notes">{net.notes}</p> : null}
    {net.mhz !== undefined || net.link ? <div className="buttons">{net.mhz !== undefined ? <TuneButton mhz={net.mhz} mode={net.mode} info={net.notes} /> : null}{net.link ? <a href={net.link} target="_blank" rel="noopener noreferrer">Net page</a> : null}</div> : null}
  </li>;
}
const SHOWN = 15;
export function NetsPanel() {
  const { data, error } = useNets();
  const { now, on, coming } = useSchedule(data?.nets);
  const activated = data?.nets.filter((n) => n.rule.kind === 'activated') ?? [];
  return <>
    <section>
      <h2>On now by schedule</h2>
      {error ? <p className="err">Your nets could not be read: {error}</p> : null}
      {!data ? (error ? null : <p className="dim">Loading nets…</p>)
        : on.length ? <ul className="list">{on.map(({ net, s }) => <Row key={net.id} net={net} time={when(net, s, now)} />)}</ul>
        : <p>{data.nets.length ? 'None of your nets.' : data.warning ? 'Not known. See My nets below.' : 'You have no nets yet. Add them below.'}</p>}
      <p className="dim">Times come from your own list. The program cannot know whether a net is really on the air.</p>
    </section>
    {coming.length ? <section><h2>Next by schedule</h2>
      <ul className="list">{coming.slice(0, SHOWN).map(({ net, s }) => <Row key={net.id} net={net} time={when(net, s, now)} />)}</ul>
      {coming.length > SHOWN ? <p className="dim">{coming.length - SHOWN} more under My nets.</p> : null}
    </section> : null}
    {activated.length ? <section><h2>When activated</h2><ul className="list">{activated.map((n) => <Row key={n.id} net={n} />)}</ul></section> : null}
  </>;
}

/** The short list in the Now tab. Nothing when there is nothing to say. */
export function NetsNow() {
  const { data } = useNets();
  const { now, on, coming } = useSchedule(data?.nets);
  const list = [
    ...on.map((x) => ({ ...x, text: 'On now by schedule, until ' + hm(x.s.end) })),
    ...coming.filter((x) => x.s.start - now <= 12 * 3600000).map((x) => ({ ...x, text: day(x.s.start, now) + hm(x.s.start) + ' by schedule' })),
  ].slice(0, 3);
  if (!list.length) return null;
  return <section><h2>Nets</h2><ul className="list">{list.map(({ net, s, text }) => <li key={net.id + s.start}>
    <div className="row"><b>{net.name}</b>{net.mhz !== undefined ? <TuneButton mhz={net.mhz} mode={net.mode} info={net.notes} /> : null}</div>
    <small>{[text, channel(net)].filter(Boolean).join('. ')}</small>
  </li>)}</ul></section>;
}
