import { useState } from 'react';
import { ALL_BANDS, bandOf } from '../../shared/bands.ts';
import { bearingDeg, distanceKm } from '../../shared/geo.ts';
import { ago } from '../map/kit.ts';
import { theMap } from '../map/MapView.tsx';
import { tuneRig, useApi, useNow, useStore } from '../store.ts';
import { Seg } from './Conditions.tsx';

type Row = { kind: string; call: string; khz: number; what: string; time: number; lat: number; lon: number; mode?: string };
export function Spots() {
  const st = useStore((s) => s.station)!;
  const canTune = useStore((s) => !!s.station?.integrations.rigctld.allowTune && s.equipment.rig?.state === 'connected');
  const [kind, setKind] = useState('All');
  const [band, setBand] = useState('');
  const dx = useApi<any[]>('dx', 60);
  const pota = useApi<any[]>('pota', 60);
  const sota = useApi<any[]>('summits', 60);
  useNow(30000);
  const rows: Row[] = [
    ...(dx.data ?? []).filter((s) => !s.summit).map((s) => ({ kind: 'DX', call: s.call, khz: s.khz, what: [s.country, s.info].filter(Boolean).join(', '), time: s.time, lat: s.lat, lon: s.lon })),
    ...(pota.data ?? []).map((s) => ({ kind: 'POTA', call: s.call, khz: s.khz, what: s.ref + ' ' + s.name + ', ' + s.where, time: s.time, lat: s.lat, lon: s.lon, mode: s.mode })),
    ...(sota.data ?? []).map((s) => ({ kind: 'SOTA', call: s.call, khz: s.khz, what: s.summit + ' ' + s.info, time: s.time, lat: s.lat, lon: s.lon })),
  ].filter((r) => (kind === 'All' || r.kind === kind) && (!band || bandOf(r.khz / 1000)?.id === band)).sort((a, b) => b.time - a.time);
  const errors = [dx.error, pota.error].filter(Boolean);
  return <div className="stack"><section>
    <div className="row"><Seg label="Kind" value={kind} options={['All', 'DX', 'POTA', 'SOTA']} onChange={setKind} />
      <select aria-label="Band" value={band} onChange={(e) => setBand(e.target.value)}><option value="">All bands</option>{ALL_BANDS.map((b) => <option key={b.id}>{b.id}</option>)}</select></div>
    {errors.map((e) => <p className="err" key={e}>{e}</p>)}
    {!rows.length ? <p className="dim">{dx.data || pota.data ? 'Nothing spotted with these filters.' : 'Loading spots…'}</p> : <ul className="spots">{rows.slice(0, 150).map((r, i) => <li key={r.call + r.khz + i}>
      <button className="spot" onClick={() => theMap?.flyTo({ center: [r.lon, r.lat], zoom: 5 })}>
        <b>{r.call}</b><span className="num">{(r.khz / 1000).toFixed(4)}{r.mode ? ' ' + r.mode : ''}</span><span className="dim">{ago(r.time)}</span>
        <span className="wide">{r.what}</span><span className="wide dim">{r.kind} · {Math.round(distanceKm(st, r)).toLocaleString()} km at {Math.round(bearingDeg(st, r))}°</span>
      </button>{canTune ? <button onClick={() => tuneRig(r.khz / 1000, r.mode)}>Tune</button> : null}</li>)}</ul>}
  </section></div>;
}

const TOPICS: Record<string, string> = { All: '', Ham: 'ham', World: 'world', Defense: 'defense' };
export function News() {
  const [topic, setTopic] = useState('All');
  const n = useApi<any[]>('news', 300);
  const st = useApi<{ feeds: any[] }>('status', 60);
  const rows = (n.data ?? []).filter((x) => !TOPICS[topic] || x.topic === TOPICS[topic]);
  const down = st.data?.feeds.filter((f) => !f.ok) ?? [];
  return <div className="stack">
    <section><div className="row"><h2>Headlines</h2><Seg label="Topic" value={topic} options={Object.keys(TOPICS)} onChange={setTopic} /></div>
      {n.error ? <p className="err">{n.error}</p> : !n.data ? <p className="dim">Loading…</p> : null}
      <ul className="list">{rows.map((x, i) => <li key={i}>{x.link ? <a href={x.link} target="_blank" rel="noopener noreferrer">{x.title}</a> : x.title}<small>{x.source}{x.time ? ', ' + ago(x.time) : ''}</small></li>)}</ul></section>
    <section><h2>Data sources</h2><p>{st.data ? (st.data.feeds.length - down.length) + ' of ' + st.data.feeds.length + ' sources used so far are working.' : 'Checking…'}</p>
      <ul className="list">{down.map((f) => <li key={f.feed}>{f.feed}: {f.error}<small>{f.lastGood ? 'Showing data from ' + ago(f.lastGood) : 'No data yet'}</small></li>)}</ul></section>
  </div>;
}

export function Radios({ openStation }: { openStation: () => void }) {
  const eq = useStore((s) => s.equipment);
  const packets = useStore((s) => s.packets);
  const decodes = useStore((s) => s.decodes);
  useNow(5000);
  const state = (x: any) => ({ off: 'Off', connecting: x?.detail ?? 'Connecting…', connected: 'Connected', error: 'Not connected: ' + (x?.detail ?? 'unknown problem') } as any)[x?.state] ?? 'Off';
  return <div className="stack">
    <section><h2>HF radio</h2>{eq.rig?.state === 'connected' ? <p className="big num">{eq.rig.mhz?.toFixed(4)} <small>MHz {eq.rig.mode}</small></p> : null}<p>{state(eq.rig)}</p></section>
    <section><h2>WSJT-X</h2><p>{state(eq.wsjtx)}{eq.wsjtx?.mhz ? ' on ' + eq.wsjtx.mhz.toFixed(4) + ' MHz ' + eq.wsjtx.mode : ''}</p>
      {decodes.length ? <ul className="list mono">{decodes.slice(0, 30).map((d, i) => <li key={i}>{d.snr} dB {d.message}</li>)}</ul> : null}</section>
    <section><h2>MeshCore</h2><p>{state(eq.mesh)}{eq.mesh?.name ? ' to ' + eq.mesh.name : ''}</p>
      {packets.length ? <div className="scroll"><table className="plain"><thead><tr><th>Heard</th><th>Type</th><th>Route</th><th>Hops</th><th>SNR</th><th>RSSI</th></tr></thead><tbody>{packets.slice(0, 60).map((p, i) => <tr key={i}><td>{ago(p.time)}</td><td>{p.kind}</td><td>{p.route}</td><td>{p.hops}</td><td>{p.snr}</td><td>{p.rssi}</td></tr>)}</tbody></table></div> : null}</section>
    <p className="dim">Links are listen-only, except that you can allow the map to tune the HF radio. Nothing here can key a transmitter.</p>
    <button onClick={openStation}>Set up radio links</button>
  </div>;
}
