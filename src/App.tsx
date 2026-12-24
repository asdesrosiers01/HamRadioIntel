import { useEffect, useState } from 'react';
import { nextSunEvent, toGrid } from '../shared/geo.ts';
import { VHF_BANDS } from '../shared/bands.ts';
import { MapView, theMap } from './map/MapView.tsx';
import { GROUPS, LAYERS } from './map/layers.ts';
import { api, connectLive, getState, setState, useApi, useNow, useStore, type State } from './store.ts';
import { BANDS, Conditions } from './panels/Conditions.tsx';
import { Passes, usePassAlerts, usePasses, useSatellites } from './panels/Passes.tsx';
import { News, Radios, Spots } from './panels/Activity.tsx';
import { StationForm } from './panels/StationForm.tsx';

const TABS = ['Conditions', 'Spots', 'Passes', 'Radios', 'News', 'Station'] as const;
const clock = (t: number, timeZone?: string) => new Date(t).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function App() {
  const station = useStore((s) => s.station);
  const [error, setError] = useState('');
  useEffect(() => {
    api('config').then((c) => { setState({ station: c.station, configured: c.configured }); connectLive(); }, (e) => setError('The HamRadioIntel server is not answering (' + e.message + '). Start it with npm start, then reload.'));
  }, []);
  if (error) return <p className="boot err">{error}</p>;
  return station ? <Main /> : <p className="boot">Loading station…</p>;
}

function Main() {
  const station = useStore((s) => s.station)!;
  const configured = useStore((s) => s.configured);
  const wall = useStore((s) => s.wall);
  const toasts = useStore((s) => s.toasts);
  const [tab, setTab] = useState<(typeof TABS)[number]>(configured ? 'Conditions' : 'Station');
  const [side, setSide] = useState(innerWidth > 1000);
  const [layersOpen, setLayersOpen] = useState(innerWidth > 1000);
  const { sats, error } = useSatellites();
  const list = usePasses(sats, station);
  usePassAlerts(list, station);
  useEffect(() => {
    const out = () => { if (!document.fullscreenElement && getState().wall) setState({ wall: false }); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setState({ wall: false }); };
    document.addEventListener('fullscreenchange', out);
    addEventListener('keydown', key);
    return () => { document.removeEventListener('fullscreenchange', out); removeEventListener('keydown', key); };
  }, []);
  return <div className={'app' + (wall ? ' wall' : '')}>
    {wall ? <WallBar /> : <TopBar layersOpen={layersOpen} side={side} onLayers={() => setLayersOpen(!layersOpen)} onSide={() => setSide(!side)} />}
    <main>
      {!wall && layersOpen ? <Layers /> : null}
      <div className="mapbox"><MapView />{wall ? null : <MapTools />}<Legend /></div>
      {!wall && side ? <aside className="side"><nav aria-label="Panels">{TABS.map((t) => <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>{t}</button>)}</nav>
        <div className="panel">{tab === 'Conditions' ? <Conditions /> : tab === 'Spots' ? <Spots /> : tab === 'Passes' ? <Passes sats={sats} error={error} list={list} /> : tab === 'Radios' ? <Radios openStation={() => setTab('Station')} /> : tab === 'News' ? <News /> : <StationForm />}</div></aside> : null}
    </main>
    <div className="toasts" role="status">{toasts.map((t) => <div key={t.id}>{t.text}</div>)}</div>
  </div>;
}

function Clock() {
  const now = useNow();
  return <><div className="clock"><b>{clock(now, 'UTC')}</b><span>UTC</span></div><div className="clock"><b>{clock(now)}</b><span>Local</span></div></>;
}
function TopBar({ layersOpen, side, onLayers, onSide }: { layersOpen: boolean; side: boolean; onLayers: () => void; onSide: () => void }) {
  const st = useStore((s) => s.station)!;
  const solar = useApi('solar', 120).data;
  const minute = Math.floor(useNow(30000) / 60000);
  const [sun, setSun] = useState<ReturnType<typeof nextSunEvent>>(null);
  useEffect(() => setSun(nextSunEvent(st, minute * 60000)), [st, minute]);
  const startWall = () => { setState({ wall: true, layers: { ...getState().layers, night: true, sunmoon: true } }); document.documentElement.requestFullscreen?.().catch(() => {}); };
  return <header>
    <button aria-pressed={layersOpen} onClick={onLayers}>Layers</button>
    <h1>{st.callsign}<span>{toGrid(st.lat, st.lon)}</span></h1>
    <Clock />
    <div className="facts">
      {sun ? <span>{sun.type === 'sunrise' ? 'Sunrise' : 'Sunset'} <b>{new Date(sun.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</b></span> : null}
      {solar ? <><span>SFI <b>{solar.sfi ?? 'n/a'}</b></span><span>Kp <b>{solar.kp ?? 'n/a'}</b></span><span>X-ray <b>{solar.xrayClass ?? 'n/a'}</b></span></> : null}
    </div>
    <button onClick={startWall}>Wall map</button>
    <button aria-pressed={side} onClick={onSide}>Panel</button>
  </header>;
}

function Layers() {
  const on = useStore((s) => s.layers);
  const status = useStore((s) => s.status);
  const opacity = useStore((s) => s.opacity);
  const [q, setQ] = useState('');
  const match = LAYERS.filter((l) => (l.name + ' ' + l.about).toLowerCase().includes(q.toLowerCase()));
  const count = Object.values(on).filter(Boolean).length;
  return <aside className="layers">
    <div className="row"><input type="search" placeholder="Find a layer" aria-label="Find a layer" value={q} onChange={(e) => setQ(e.target.value)} />{count ? <button onClick={() => setState({ layers: {} })}>Clear {count}</button> : null}</div>
    {GROUPS.map((g) => { const ls = match.filter((l) => l.group === g); return ls.length ? <section key={g}><h2>{g}</h2>{ls.map((l) => {
      const s = status[l.id];
      return <div className="layer" key={l.id}><label title={l.about}><input type="checkbox" checked={!!on[l.id]} onChange={(e) => setState({ layers: { ...on, [l.id]: e.target.checked } })} /><span>{l.name}</span>
        {s?.state === 'loading' ? <small>Loading</small> : s?.state === 'empty' ? <small>None now</small> : s?.state === 'error' ? <small className="err">Unavailable</small> : s?.note && s.note.length < 9 ? <small>{s.note}</small> : null}</label>
        {on[l.id] ? <div className="about">{s?.state === 'error' ? <p className="err">{s.note}</p> : null}<p>{l.about}</p>{s?.note && s.state === 'ok' && s.note.length >= 9 ? <p>{s.note}</p> : null}{l.credit ? <p>Source: {l.credit}</p> : null}
          {theMap?.getLayer(l.id) && l.id !== 'night' ? <label className="slider">Opacity<input type="range" min="0.1" max="1" step="0.05" value={opacity[l.id] ?? 0.7} onChange={(e) => setState({ opacity: { ...opacity, [l.id]: Number(e.target.value) } })} /></label> : null}</div> : null}</div>;
    })}</section> : null; })}
  </aside>;
}

function MapTools() {
  const { base, globe, band, vband, layers } = useStore((s) => s);
  const uses = (k: 'band' | 'vband') => LAYERS.some((l) => layers[l.id] && l.uses?.includes(k));
  return <div className="tools">
    <select aria-label="Base map" value={base} onChange={(e) => setState({ base: e.target.value as State['base'] })}><option value="dark">Dark map</option><option value="earth">Earth from space</option><option value="streets">Streets</option></select>
    <button aria-pressed={globe} onClick={() => setState({ globe: !globe })}>Globe</button>
    <button onClick={() => { const s = getState().station; if (s) theMap?.flyTo({ center: [s.lon, s.lat], zoom: 8 }); }}>Go to station</button>
    {uses('band') ? <select aria-label="HF band" value={band} onChange={(e) => setState({ band: e.target.value })}>{BANDS.map((b) => <option key={b}>{b}</option>)}</select> : null}
    {uses('vband') ? <select aria-label="VHF/UHF band" value={vband} onChange={(e) => setState({ vband: e.target.value })}>{VHF_BANDS.map((b) => <option key={b.id}>{b.id}</option>)}</select> : null}
  </div>;
}
function Legend() {
  const layers = useStore((s) => s.layers);
  const shown = LAYERS.filter((l) => layers[l.id] && l.legend);
  // Layers coloured by band share one key.
  const unique = shown.filter((l, i) => shown.findIndex((x) => x.legend === l.legend) === i);
  return unique.length ? <div className="legend">{unique.map((l) => <div key={l.id}><b>{shown.filter((x) => x.legend === l.legend).map((x) => x.name).join(', ')}</b><p>{l.legend!.map((x) => <span key={x.label}><i style={{ background: x.color }} />{x.label}</span>)}</p></div>)}</div> : null;
}

const CITIES: [string, string][] = [['Honolulu', 'Pacific/Honolulu'], ['Los Angeles', 'America/Los_Angeles'], ['New York', 'America/New_York'], ['São Paulo', 'America/Sao_Paulo'], ['London', 'Europe/London'], ['Johannesburg', 'Africa/Johannesburg'], ['Dubai', 'Asia/Dubai'], ['Delhi', 'Asia/Kolkata'], ['Tokyo', 'Asia/Tokyo'], ['Sydney', 'Australia/Sydney'], ['Auckland', 'Pacific/Auckland']];
function WallBar() {
  const now = useNow();
  const [xs, setXs] = useState<{ x: number; h: number }[]>([]);
  useEffect(() => {
    const map = theMap;
    if (!map) return;
    const mark = () => setXs(Array.from({ length: 24 }, (_, i) => i - 12).map((h) => ({ x: map.project([h * 15, 0]).x, h })));
    const fit = () => { map.resize(); map.jumpTo({ center: [0, 18], zoom: Math.log2(innerWidth / 512) }); mark(); };
    const t = setTimeout(fit, 100);
    map.on('move', mark);
    addEventListener('resize', fit);
    return () => { clearTimeout(t); map.off('move', mark); removeEventListener('resize', fit); map.jumpTo({ zoom: 1.6 }); };
  }, []);
  return <div className="wallbar">
    <div className="hours">{xs.map(({ x, h }) => { const t = new Date(now + h * 3600000).getUTCHours(); return <span key={h} style={{ left: x }} className={t < 6 || t >= 18 ? 'pm' : ''}>{String(t).padStart(2, '0')}</span>; })}</div>
    <div className="wallrow"><Clock />{CITIES.map(([c, z]) => <div className="city" key={c}><b>{clock(now, z).slice(0, 5)}</b><span>{c}</span></div>)}
      <button onClick={() => { setState({ wall: false }); if (document.fullscreenElement) document.exitFullscreen(); }}>Exit wall map</button></div>
  </div>;
}
