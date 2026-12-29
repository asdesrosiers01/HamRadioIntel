import { useEffect, useRef, useState } from 'react';
import { nextSunEvent, toGrid } from '../shared/geo.ts';
import { VHF_BANDS } from '../shared/bands.ts';
import { MapView } from './map/MapView.tsx';
import { flyTo, getMap } from './map/current.ts';
import { GROUPS, LAYERS } from './map/layers.ts';
import { Gate } from './features/access/Gate.tsx';
import { EmergencyHost } from './features/emergency/Host.tsx';
import { Banner } from './features/offline/Banner.tsx';
import type { SlotId } from './features/types.ts';
import { WEB, asOf, oldText } from '../shared/ages.ts';
import { startNotify } from './notify.ts';
import { closeToast, connectLive, disconnectLive, getState, loadConfig, setState, toast, useApi, useNow, useStore, type LayerStatus, type State } from './store.ts';
import { BANDS, Conditions } from './panels/Conditions.tsx';
import { Passes, usePasses, useSatellites } from './panels/Passes.tsx';
import { Radios, Spots } from './panels/Activity.tsx';
import { Now, activeAlerts } from './panels/Now.tsx';
import { Setup } from './panels/Setup.tsx';
import { Age } from './panels/Age.tsx';
import { Boundary, Slot, hasPanels } from './panels/Slot.tsx';

const TABS: [SlotId, string][] = [['now', 'Now'], ['conditions', 'Conditions'], ['spots', 'Spots'], ['sky', 'Sky'], ['nets', 'Nets'], ['radios', 'Radios'], ['setup', 'Setup']];
const clock = (t: number, timeZone?: string) => new Date(t).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit' });

export const App = () => <Gate><Page /></Gate>;
function Page() {
  const station = useStore((s) => s.station);
  const [error, setError] = useState('');
  useEffect(() => {
    // The login form can take the place of this page and give it back, so everything started here also stops.
    let shown = true;
    loadConfig().then(() => { if (!shown) return; if (!getState().configured) setState({ tab: 'setup', side: true }); connectLive(); }, (e) => setError('The HamRadioIntel server is not answering (' + e.message + '). Start it with npm start, then reload.'));
    const stopNotify = startNotify();
    return () => { shown = false; stopNotify(); disconnectLive(); };
  }, []);
  if (error) return <p className="boot err">{error}</p>;
  return station ? <><Main /><Boundary name="The emergency view"><EmergencyHost /></Boundary></> : <p className="boot">Loading station…</p>;
}

function Main() {
  const station = useStore((s) => s.station)!;
  const wall = useStore((s) => s.wall);
  const toasts = useStore((s) => s.toasts);
  const tab = useStore((s) => s.tab);
  const side = useStore((s) => s.side);
  const [layersOpen, setLayersOpen] = useState(innerWidth > 1000);
  // On a small screen the two drawers would lie on top of each other, so opening one closes the other.
  useEffect(() => { if (side && innerWidth <= 1000) setLayersOpen(false); }, [side]);
  const toggleLayers = () => { if (!layersOpen && innerWidth <= 1000) setState({ side: false }); setLayersOpen(!layersOpen); };
  // The button that opened the wall map gets the keyboard back.
  const walled = useRef(false);
  useEffect(() => { if (walled.current && !wall) document.getElementById('wall-button')?.focus(); walled.current = wall; }, [wall]);
  const { sats, error } = useSatellites();
  const list = usePasses(sats, station);
  useEffect(() => {
    const out = () => { if (!document.fullscreenElement && getState().wall) setState({ wall: false }); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setState({ wall: false }); };
    document.addEventListener('fullscreenchange', out);
    addEventListener('keydown', key);
    return () => { document.removeEventListener('fullscreenchange', out); removeEventListener('keydown', key); };
  }, []);
  return <div className={'app' + (wall ? ' wall' : '')}>
    {wall ? <WallBar /> : <TopBar layersOpen={layersOpen} side={side} onLayers={toggleLayers} onSide={() => setState({ side: !side })} />}
    <main>
      {!wall && layersOpen ? <Layers /> : null}
      <div className="mapside"><Banner /><div className="mapbox"><MapView />{wall ? null : <MapTools />}<Legend /></div></div>
      {!wall && side ? <aside className="side" aria-label="Panel"><nav aria-label="Panels">{TABS.map(([t, name]) => <button key={t} aria-pressed={t === tab} onClick={() => setState({ tab: t })}>{name}</button>)}</nav>
        <div className="panel" key={tab}><Boundary name="This tab">{tab === 'now' ? <Now /> : tab === 'conditions' ? <><Conditions /><div className="stack more"><Slot name="conditions" /></div></> : tab === 'spots' ? <Spots /> : tab === 'sky' ? <Passes sats={sats} error={error} list={list} />
          : tab === 'nets' ? <div className="stack">{hasPanels('nets') ? <Slot name="nets" /> : <p className="dim">No net lists yet.</p>}</div> : tab === 'radios' ? <Radios openStation={() => setState({ tab: 'setup' })} /> : <Setup />}</Boundary></div></aside> : null}
    </main>
    <div className="toasts" role="status">{toasts.filter((t) => !wall || t.urgent || !t.title).map((t) => <div key={t.id} className={t.urgent ? 'urgent' : ''} role={t.urgent ? 'alert' : undefined}>{t.title ? <b>{t.title}</b> : null}<span>{t.text}</span><button aria-label="Close message" onClick={() => closeToast(t.id)}>×</button></div>)}</div>
  </div>;
}

function Clock() {
  const now = useNow();
  return <><div className="clock"><b>{clock(now, 'UTC')}</b><span>UTC</span></div><div className="clock"><b>{clock(now)}</b><span>Local</span></div></>;
}
function TopBar({ layersOpen, side, onLayers, onSide }: { layersOpen: boolean; side: boolean; onLayers: () => void; onSide: () => void }) {
  const st = useStore((s) => s.station)!;
  const { data: solar, late } = useApi('solar', 120);
  const notices = useStore((s) => s.notices);
  const alerts = activeAlerts(notices?.active);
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
      {solar ? <><span>SFI <b>{solar.sfi ?? 'n/a'}</b> <Age late={late} feed="NOAA 10.7 cm flux" /></span><span>Kp <b>{solar.kp ?? 'n/a'}</b> <Age late={late} feed="NOAA Kp" /></span><span>X-ray <b>{solar.xrayClass ?? 'n/a'}</b> <Age late={late} feed="GOES X-ray" /></span></> : null}
    </div>
    <button className={alerts.some((a) => a.level === 'urgent') ? 'urgent' : ''} onClick={() => setState({ tab: 'now', side: true })}>Alerts{alerts.length ? ' ' + alerts.length : ''}</button>
    <button id="wall-button" onClick={startWall}>Wall map</button>
    <button aria-pressed={side} onClick={onSide}>Panel</button>
  </header>;
}

/** The few words beside the name of a layer, and whether they tell of a problem. */
function chip(id: string, s: LayerStatus | undefined, offline: boolean, now: number): [string, boolean] | null {
  if (!s) return null;
  if (offline && WEB.includes(id)) return ['Needs the Internet', true];
  if (s.age?.hidden) return ['Too old to show', true];
  if (s.state === 'loading') return ['Loading', false];
  if (s.state === 'empty') return [s.age ? 'None as of ' + asOf(s.age.at, now) : 'None now', !!s.age];
  if (s.age) return [(s.age.partly ? 'Partly ' : '') + oldText(s.age.at, now), true];
  if (s.state === 'error') return ['Unavailable', true];
  if (s.state === 'partial') return ['Incomplete', true];
  return s.note && s.note.length < 9 ? [s.note, false] : null;
}
function Layers() {
  const offline = useStore((s) => s.net?.state === 'offline');
  const now = useNow(30000);
  const on = useStore((s) => s.layers);
  const status = useStore((s) => s.status);
  const opacity = useStore((s) => s.opacity);
  const [q, setQ] = useState('');
  const match = LAYERS.filter((l) => (l.name + ' ' + l.about).toLowerCase().includes(q.toLowerCase()));
  const count = Object.values(on).filter(Boolean).length;
  return <aside className="layers" aria-label="Map layers">
    <div className="row"><input type="search" placeholder="Find a layer" aria-label="Find a layer" value={q} onChange={(e) => setQ(e.target.value)} />{count ? <button onClick={() => setState({ layers: {} })}>Clear {count}</button> : null}</div>
    {GROUPS.map((g) => { const ls = match.filter((l) => l.group === g); return ls.length ? <section key={g}><h2>{g}</h2>{ls.map((l) => {
      const s = status[l.id];
      const c = on[l.id] ? chip(l.id, s, offline, now) : null;
      return <div className="layer" key={l.id}><label title={l.about}><input type="checkbox" checked={!!on[l.id]} onChange={(e) => setState({ layers: { ...on, [l.id]: e.target.checked } })} /><span>{l.name}</span>
        {c ? <small className={c[1] ? 'err' : ''}>{c[0]}</small> : null}</label>
        {on[l.id] ? <div className="about">{s?.state === 'error' || s?.state === 'partial' ? <p className="err">{s.note}</p> : null}{s?.age ? <p className="err">{s.age.hidden ? 'Not shown: the last copy' : s.age.partly ? 'Part of this' : 'This'} is from {asOf(s.age.at, now)}.</p> : null}<p>{l.about}</p>{s?.note && s.state === 'ok' && s.note.length >= 9 ? <p>{s.note}</p> : null}{l.credit ? <p>Source: {l.credit}</p> : null}
          {getMap()?.getLayer(l.id) && l.id !== 'night' ? <label className="slider">Opacity<input type="range" min="0.1" max="1" step="0.05" value={opacity[l.id] ?? 0.7} onChange={(e) => setState({ opacity: { ...opacity, [l.id]: Number(e.target.value) } })} /></label> : null}</div> : null}</div>;
    })}</section> : null; })}
  </aside>;
}

function MapTools() {
  const { base, globe, band, vband, layers } = useStore((s) => s);
  const uses = (k: 'band' | 'vband') => LAYERS.some((l) => layers[l.id] && l.uses?.includes(k));
  return <div className="tools">
    <select aria-label="Base map" value={base} onChange={(e) => { const next = e.target.value as State['base']; setState({ base: next }); if (next === 'saved' && !getState().packs.length) toast('No area is saved yet. You can save one under Setup, Ready for offline.'); }}><option value="dark">Dark map</option><option value="earth">Earth from space</option><option value="streets">Streets</option><option value="saved">Saved areas</option></select>
    <button aria-pressed={globe} onClick={() => setState({ globe: !globe })}>Globe</button>
    <button onClick={() => { const s = getState().station; if (s) flyTo(s.lat, s.lon, 8); }}>Go to station</button>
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
  const urgent = activeAlerts(useStore((s) => s.notices)?.active).filter((a) => a.level === 'urgent');
  useEffect(() => {
    const map = getMap();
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
    {urgent.length ? <div className="wallalerts" role="alert">{urgent.map((a) => <b key={a.id}>{a.title}</b>)}</div> : null}
  </div>;
}
