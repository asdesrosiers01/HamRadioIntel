import { LINKS, type AprsReply, type AprsStation, type Settings } from '../../../shared/features/aprs.ts';
import { ago, range } from '../../map/kit.ts';
import { flyTo } from '../../map/current.ts';
import { useApi, useNow, useSection, useStore } from '../../store.ts';
import './style.css';

type Link = { name: string; state: string; detail?: string };
const local = (s: AprsStation) => s.heard === 'direct' || s.heard === 'via';

/** The lists, apart from where the data comes from. */
export function AprsLists({ data }: { data: AprsReply }) {
  const { stations, messages } = data;
  const count = (h: AprsStation['heard']) => stations.filter((s) => s.heard === h).length;
  const heard = stations.filter(local).sort((a, b) => b.radioAt! - a.radioAt!).slice(0, 30);
  return <>
    <p className="num">{count('direct')} heard direct, {count('via')} via a digipeater, {count(null)} Internet only{count('relayed') ? ', ' + count('relayed') + ' relayed by others' : ''}</p>
    {heard.length ? <ul className="aprs-list">{heard.map((s) => <li key={s.call}>
      {s.lat !== null && s.lon !== null ? <button onClick={() => flyTo(s.lat!, s.lon!)}>{s.call}</button> : <b>{s.call}</b>}
      <span>{s.heard === 'direct' ? 'direct' : s.via}</span><small>{ago(s.radioAt!)}{s.lat !== null && s.lon !== null ? ', ' + range({ lat: s.lat, lon: s.lon }) : ', no position'}</small></li>)}</ul> : null}
    {messages.length ? <details><summary>Messages</summary><ul className="list">{messages.slice(0, 50).map((m, i) => <li key={i}>{m.text}<small>{m.from} to {m.to}, {ago(m.time)}</small></li>)}</ul></details> : null}
  </>;
}

export function AprsPanel() {
  const s = useSection<Settings>('aprs');
  const links = useStore((x) => x.equipment.links) as Link[] | undefined;
  const on = !!s && (s.isOn || s.kissOn);
  const { data, error } = useApi<AprsReply>(on ? 'aprs' : null, 30);
  useNow(30000);
  if (!on) return <section><h2>APRS</h2><p className="dim">Off. Turn it on under Setup.</p></section>;
  const used = (links ?? []).filter((l) => (l.name === LINKS.internet && s.isOn) || (l.name === LINKS.kiss && s.kissOn));
  const empty = !!data && !data.stations.length && !data.objects.length;
  const up = used.some((l) => l.state === 'connected' || l.state === 'listening');
  return <section><h2>APRS</h2>
    {used.filter((l) => l.state === 'blocked').map((l) => <p key={l.name} className="err">{l.name} stopped: {l.detail}</p>)}
    {error ? <p className="err">{error}</p> : null}
    {!data ? (error ? null : <p className="dim">Loading…</p>) : empty ? <p className="dim">{up ? 'Listening, nothing heard yet' : 'Nothing heard. No APRS link is connected.'}</p> : <AprsLists data={data} />}
  </section>;
}
