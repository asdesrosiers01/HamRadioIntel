import { useState } from 'react';
import { KINDS, type Notice, type RuleStatus } from '../../shared/notices.ts';
import { flyTo } from '../map/current.ts';
import { ago } from '../map/kit.ts';
import { alertsHere, desktopState, setAlertsHere } from '../notify.ts';
import { send, setState, toast, useNow, useStore } from '../store.ts';
import { News } from './Activity.tsx';
import { Slot } from './Slot.tsx';

/** The time, with the date when it was not today. */
const hm = (t: number) => {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + time;
};
export const activeAlerts = (list: Notice[] | undefined) => (list ?? []).filter((n) => n.level !== 'list')
  .sort((a, b) => Number(b.level === 'urgent') - Number(a.level === 'urgent') || b.firstAt - a.firstAt);

const act = (path: string, body: object = {}) => send('notices/' + path, 'POST', body).then((r: any) => { if (r.rules) setState({ notices: r }); }, (e) => toast(e.message));

function Alert({ n }: { n: Notice }) {
  return <li className={n.level === 'urgent' ? 'alert urgent' : 'alert'}>
    <b>{n.title}</b>
    {n.body.split('\n').map((l, i) => <p key={i}>{l}</p>)}
    {n.unconfirmedSince !== null ? <p className="err">Not confirmed since {hm(n.unconfirmedSince)}</p> : null}
    <small>{n.why} Source: {n.source}, {ago(n.observedAt)}.{n.hold === 'quiet' ? ' Held until quiet hours end.' : n.hold === 'muted' ? ' Muted.' : ''}</small>
    <div className="buttons">
      {n.lat !== undefined && n.lon !== undefined ? <button onClick={() => flyTo(n.lat!, n.lon!, 6)}>Show on map</button> : null}
      {n.url && /^https?:/i.test(n.url) ? <a href={n.url} target="_blank" rel="noopener noreferrer">More details</a> : null}
      <button onClick={() => act(n.id + '/dismiss')}>Dismiss</button>
    </div>
  </li>;
}
const RULE_STATE: Record<RuleStatus['state'], string> = { ok: 'Checked', unknown: 'Could not check', off: 'Off', waiting: 'Waiting for the first check' };

function Alerts() {
  const n = useStore((s) => s.notices);
  const [here, setHere] = useState(alertsHere);
  const [desktop, setDesktop] = useState(desktopState);
  const [allNeeded, setAllNeeded] = useState(false);
  useNow(30000);
  if (!n) return <section><h2>Alerts</h2><p className="dim">Loading alerts…</p></section>;
  const list = activeAlerts(n.active);
  const failed = n.rules.filter((r) => r.state === 'unknown');
  const checked = n.rules.filter((r) => r.state === 'ok');
  // The oldest of the good checks, so the time holds for all of them.
  const since = checked.length ? Math.min(...checked.map((r) => r.okAt!)) : null;
  const muted = Object.entries(n.mutes);
  // With a small log nearly every station is needed. They must not push the other alerts out of sight.
  const needed = list.filter((x) => x.kind === 'dx');
  const shown = [...list.filter((x) => x.kind !== 'dx'), ...(allNeeded ? needed : needed.slice(0, 3))];
  return <section>
    <h2>Alerts</h2>
    {!n.on ? <p>Alerts are turned off. Turn them on under Setup, Alerts.</p>
      : list.length ? <><ul className="alerts">{shown.map((x) => <Alert key={x.id} n={x} />)}</ul>
        {needed.length > 3 ? <button onClick={() => setAllNeeded(!allNeeded)}>{allNeeded ? 'Show fewer needed stations' : 'Show ' + (needed.length - 3) + ' more needed stations'}</button> : null}</>
      : since !== null ? <p>No {n.dismissed ? 'other ' : ''}active alerts. Checked {hm(since)}.</p>
      : n.rules.some((r) => r.state === 'waiting') ? <p className="dim">Checking…</p> : <p>Nothing is being checked for alerts.</p>}
    {n.on && n.dismissed ? <p className="dim">{n.dismissed === 1 ? '1 alert you dismissed is' : n.dismissed + ' alerts you dismissed are'} still in force.</p> : null}
    {n.on ? failed.map((r) => <p className="err" key={r.kind}>{r.name} could not be checked{r.okAt ? ' since ' + hm(r.okAt) : r.checkedAt ? ' at ' + hm(r.checkedAt) : ''} ({r.reason})</p>) : null}
    {muted.map(([k, until]) => <p key={k}>{KINDS[k]?.name ?? k} muted until {hm(until)}. <button onClick={() => act('mute', { kind: k, until: 0 })}>End mute</button></p>)}
    <label className="check"><input type="checkbox" checked={here} onChange={(e) => { setAlertsHere(e.target.checked); setHere(e.target.checked); }} />Alert in this browser</label>
    {here && desktop === 'default' ? <button onClick={() => Notification.requestPermission().then(setDesktop)}>Allow desktop notifications</button> : null}
    {here && desktop === 'denied' ? <p className="dim">This browser blocks desktop notifications. You can allow them in its site settings.</p> : null}
    <details><summary>What is checked</summary>
      <ul className="list">{n.rules.map((r) => <li key={r.kind}><div className="row"><span>{r.name}</span>{r.state !== 'off' && !n.mutes[r.kind] ? <button onClick={() => act('mute', { kind: r.kind, until: Date.now() + 8 * 3600000 })}>Mute for 8 hours</button> : null}</div>
        <small>{RULE_STATE[r.state]}{r.state === 'ok' && r.okAt ? ' ' + hm(r.okAt) : ''}{r.reason ? ': ' + r.reason : ''}</small></li>)}</ul>
      <p className="dim">Checked only while a page is open, and for 10 minutes after.{n.quiet ? ' Quiet hours are on now.' : ''}</p>
      <button onClick={() => act('test')}>Send a test alert</button>
    </details>
    {n.history.length ? <details><summary>Past alerts</summary><ul className="list">{n.history.slice(0, 30).map((h) => <li key={h.id}>{h.title}<small>{hm(h.firstAt)}{h.sentAt === null ? ', not shown' : ''}</small></li>)}</ul></details> : null}
  </section>;
}

export function Now() {
  return <div className="stack">
    <Alerts />
    <Slot name="now" />
    <News />
    <p className="dim">Do not rely on this program for safety.</p>
  </div>;
}
