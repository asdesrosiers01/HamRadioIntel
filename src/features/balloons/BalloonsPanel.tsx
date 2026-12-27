import { direction, GAP, heightText, KIND_NAMES, mhzText, milesText, phaseText, type BalloonsReply } from '../../../shared/features/balloons.ts';
import { flyTo } from '../../map/current.ts';
import { ago } from '../../map/kit.ts';
import { useApi, useNow } from '../../store.ts';
import './style.css';

const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function BalloonList({ data }: { data: BalloonsReply }) {
  const { balloons, sources: s } = data;
  const none = s.aprs === 'off' && s.sondehub === 'off';
  return <>
    {none ? <p>Turn on APRS or SondeHub to see balloons.</p> : s.sondehub === 'off' ? <p className="dim">Showing balloons that use APRS only.</p> : null}
    {s.aprs === 'unknown' ? <p className="err">APRS may have missed balloons{s.aprsReason ? ': ' + s.aprsReason : ''}</p> : null}
    {['waiting', 'blocked', 'error', 'quiet'].includes(s.sondehub) ? <p className="err">SondeHub: {s.sondehubDetail || s.sondehub}</p> : s.sondehubGap ? <p className="err">{GAP}</p> : null}
    {balloons.length ? <ul className="balloons-list">{balloons.map((b) => <li key={b.kind + b.id}>
      <div><b>{b.id}</b><button onClick={() => flyTo(b.lat, b.lon, 7)}>Show</button></div>
      <div>{milesText(b.miles)} {direction(b.bearing)} ({Math.round(b.km).toLocaleString()} km)</div>
      <div className="dim">{[b.strength === 'possible' ? 'May be a balloon' : KIND_NAMES[b.kind], b.type, heightText(b.altM), phaseText(b.phase), mhzText(b.mhz), ago(b.time)].filter(Boolean).join(' · ')}</div>
      {b.landing && b.phase !== 'landed' ? <div className="dim">Predicted landing {milesText(b.landing.miles)} away{b.landing.time ? ' at ' + hm(b.landing.time) : ''}. The real place can differ.</div> : null}
    </li>)}</ul> : none ? null : <p>No balloons reported. Coverage depends on volunteer receivers.</p>}
    {balloons.some((b) => b.source === 'SondeHub') ? <small>Data: <a href="https://sondehub.org" target="_blank" rel="noopener noreferrer">SondeHub</a>, <a href="https://creativecommons.org/licenses/by-sa/2.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 2.0</a></small> : null}
  </>;
}
export function BalloonsPanel() {
  const { data, error } = useApi<BalloonsReply>('balloons', 30);
  useNow(30000);
  return <section><h2>Balloons</h2>{error ? <p className="err">{error}</p> : null}{data ? <BalloonList data={data} /> : error ? null : <p>Loading…</p>}</section>;
}
