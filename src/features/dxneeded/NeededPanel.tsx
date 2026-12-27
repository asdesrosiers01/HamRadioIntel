import { useEffect, useState } from 'react';
import { isOpen, needTitle, type NeededItem, type NeededReply, unread } from '../../../shared/needed.ts';
import { flyTo } from '../../map/current.ts';
import { ago } from '../../map/kit.ts';
import { onLive, useApi, useNow, useSection } from '../../store.ts';
import { TuneButton } from '../privileges/TuneButton.tsx';
import './style.css';

const YEAR = 365 * 86400000;
function useNeeded() {
  const r = useApi<NeededReply>('needed', 60);
  const settings = useSection('dxneeded');
  const licence = useSection('privileges');
  useEffect(r.reload, [settings, licence]);
  useEffect(() => onLive('log', r.reload), []);
  useNow(30000);
  return r;
}
const Items = ({ list }: { list: NeededItem[] }) => <ul className="spots needed">{list.map((i) => <li key={i.call + i.band}>
  <button className="spot" onClick={() => { if (i.lat !== null && i.lon !== null) flyTo(i.lat, i.lon); }}>
    <b>{i.call}</b><span className="num">{i.mhz.toFixed(4)} {i.mode}</span><span className="dim">{ago(i.time)}</span>
    {i.needs.map((n) => <span className="wide" key={n.kind}><b className={'badge ' + n.grade}>{needTitle(n)}</b> <span className="dim">{n.why}{n.grade === 'log' ? '. You logged this call there before' : ''}</span></span>)}
    <span className={isOpen(i.open) ? 'wide open' : 'wide dim'}>{i.open.text}</span>
    {i.licence ? <span className="wide dim">{i.licence}</span> : null}
    <span className="wide dim">{i.source}</span>
  </button><TuneButton mhz={i.mhz} mode={i.mode || undefined} info={i.info} /></li>)}</ul>;

const SHOW = { All: '', Country: 'country', State: 'state', Grid: 'grid' } as const;
export function NeededPanel() {
  const { data, error } = useNeeded();
  const [show, setShow] = useState<keyof typeof SHOW>('All');
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const list = (data?.items ?? []).filter((i) => (!open || isOpen(i.open)) && (!SHOW[show] || i.needs.some((n) => n.kind === SHOW[show])));
  const down = (data?.sources ?? []).filter((s) => !s.ok).map((s) => s.name);
  const made = data?.ctyDate ? Date.parse(data.ctyDate) : NaN;
  const month = Number.isFinite(made) ? new Date(made).toLocaleDateString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
  return <section>
    <h2>Needed</h2>
    {error ? <p className="err">{error}</p> : null}
    {!data ? error ? null : <p className="dim">Comparing spots with your log…</p> : !data.ready ? <p>{data.reason}</p> : <>
      <div className="row"><span className="seg" role="group" aria-label="Needed">{(Object.keys(SHOW) as (keyof typeof SHOW)[]).map((k) => <button key={k} aria-pressed={show === k} onClick={() => setShow(k)}>{k}</button>)}</span>
        <button aria-pressed={open} onClick={() => setOpen(!open)}>Open now</button></div>
      {data.reason ? <p className="err">{data.reason}</p> : list.length ? <Items list={all ? list : list.slice(0, 8)} /> : <p className="dim">{data.items.length ? 'Nothing with these filters.' : unread(data.sources) ? 'Nothing new for you from the sources that could be read.' : 'Nothing on the air now is new for you.'}</p>}
      {list.length > 8 ? <button onClick={() => setAll(!all)}>{all ? 'Show fewer' : 'Show all ' + list.length}</button> : null}
      {down.length ? <p className={unread(data.sources) ? 'err' : 'dim'}>Not available now: {down.join(', ')}.</p> : null}
      <p className="dim">Your log: {data.log.contacts.toLocaleString()} contacts, {data.log.countries} countries, {data.log.states} states, {data.log.grids} grids.{data.log.estimated ? ' For ' + data.log.estimated.toLocaleString() + ' contacts the country was worked out from the callsign or name.' : ''}</p>
      {month ? <p className="dim">Country data is from {month}.{Date.now() - made > YEAR ? ' Newer callsigns may be missing or wrong.' : ''}</p> : null}
    </>}
  </section>;
}
export function WorthWorking() {
  const { data } = useNeeded();
  const list = (data?.items ?? []).filter((i) => isOpen(i.open)).slice(0, 5);
  return list.length ? <section><h2>Worth working now</h2><Items list={list} /></section> : null;
}
