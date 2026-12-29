// Setup: save map areas, and fetch the data that is worth having before the Internet goes.
import { useEffect, useState } from 'react';
import { ageText, asOf, routeKey } from '../../../shared/ages.ts';
import { MAX_PACKS, type OfflineState, type Pack } from '../../../shared/features/offline.ts';
import { RADII, boundsOf, planOf } from '../../../shared/tiles.ts';
import { getMap } from '../../map/current.ts';
import { api, applyNet, replies, send, setState, useNow, useStore } from '../../store.ts';

const mb = (bytes: number) => (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0) + ' MB';
const detail = (zoom: number) => (zoom >= 13 ? 'Streets' : zoom >= 11 ? 'Main roads' : 'Overview');
const middle = () => { const c = getMap()?.getCenter().wrap(); return c ? { lat: c.lat, lon: c.lng } : null; };

export function OfflinePanel() {
  const net = useStore((s) => s.net);
  const now = useNow(30000);
  // The time of the last contact is not announced, so it is read while this panel is open.
  useEffect(() => { api<OfflineState>('offline').then(applyNet).catch(() => {}); }, [now]);
  return <section>
    <h2>Ready for offline</h2>
    <p>{net?.state === 'online' ? 'Online.' : net?.state === 'offline' ? 'Offline.' : 'Not known yet whether the Internet can be reached.'}{net?.lastOkAt ? ' Last Internet contact ' + asOf(net.lastOkAt, now) + '.' : ''}</p>
    <Areas now={now} />
    <GetReady />
    <p className="dim">Alerts for weather and flares do not work offline. Do not rely on this program for safety.</p>
  </section>;
}

function Areas({ now }: { now: number }) {
  const packs = useStore((s) => s.packs);
  const job = useStore((s) => s.job);
  const station = useStore((s) => s.station)!;
  const configured = useStore((s) => s.configured);
  const [name, setName] = useState('');
  const [here, setHere] = useState(configured);
  const [radiusKm, setRadius] = useState(100);
  const [centre, setCentre] = useState(middle);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    const map = getMap();
    const f = () => setCentre(middle());
    map?.on('moveend', f);
    return () => { map?.off('moveend', f); };
  }, []);
  const at = here && configured ? { lat: station.lat, lon: station.lon } : centre;
  const busy = job?.state === 'running';
  const full = packs.length >= MAX_PACKS;
  const post = (path: string, body: object = {}) => send(path, 'POST', body).then((r) => { applyNet(r as OfflineState); setMsg(''); return true; }, (e) => { setMsg(e.message); return false; });
  const usable = !!at && Math.abs(at.lat) <= 80;
  const save = async () => { if (at && await post('offline/packs', { name, ...at, radiusKm })) setName(''); };
  return <>
    <h3>Saved map areas</h3>
    <p>A saved area shows roads, water and places without the Internet. Choose <b>Saved areas</b> as the base map, or go offline while Streets or Earth is chosen.</p>
    {packs.length ? <ul className="passes">{packs.map((p) => <Area key={p.id} p={p} now={now} busy={busy} post={post} />)}</ul> : null}
    {busy ? <div role="group" aria-label="Saving a map area">
      <p>Saving {job.name}.</p>
      <progress aria-label="Tiles saved" max={job.planned} value={job.done} />
      <p className="dim">Zoom {job.zoom || 6}, {job.done.toLocaleString()} of {job.planned.toLocaleString()} tiles, {mb(job.bytes)}</p>
      <button type="button" onClick={() => post('offline/cancel')}>Cancel</button>
    </div> : null}
    <p role="status" className={msg || job?.error ? 'err' : 'dim'}>{msg || (job && !busy ? (job.error ? job.name + ' was not saved. ' + job.error : job.name + ' is saved. ' + (job.note ?? '')) : '')}</p>
    {busy ? null : full ? <p className="dim">You can save {MAX_PACKS} areas. Delete one to save another.</p> : <form className="section" aria-label="Save a map area" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="field"><span>Name of the area</span><input required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field"><span>Centre</span><select value={here && configured ? 'station' : 'map'} onChange={(e) => setHere(e.target.value === 'station')}>{configured ? <option value="station">My station</option> : null}<option value="map">Middle of the map</option></select></label>
      <label className="field"><span>Radius</span><select value={radiusKm} onChange={(e) => setRadius(Number(e.target.value))}>{RADII.map((r) => <option key={r} value={r}>{r} km</option>)}</select></label>
      <p className="dim">{!usable ? 'Areas can be saved between 80° south and 80° north.' : 'About ' + planOf({ ...at, radiusKm }).total.toLocaleString() + ' map tiles, at most 45 MB. OpenFreeMap will see which area you save. The centre is rounded to about 10 km.'}</p>
      <div className="buttons"><button className="primary" disabled={!usable}>Save area</button></div>
    </form>}
  </>;
}
function Area({ p, now, busy, post }: { p: Pack; now: number; busy: boolean; post: (path: string, body?: object) => Promise<boolean> }) {
  const [sure, setSure] = useState(false);
  const show = () => {
    const [w, s, e, n] = boundsOf(p)[0];
    // On a small screen the panel lies over the map.
    setState(innerWidth > 1000 ? { base: 'saved' } : { base: 'saved', side: false });
    getMap()?.fitBounds([[w, s], [e, n]], { padding: 20 });
  };
  return <li>
    <div><b>{p.name}</b><span>{detail(p.maxZoom)}</span></div>
    <div className="dim">{p.radiusKm} km around {p.lat.toFixed(1)}, {p.lon.toFixed(1)}. {p.tiles.toLocaleString()} tiles, {mb(p.bytes)}. Saved {asOf(p.savedAt, now)}{p.version ? ', map of ' + p.version.replace(/^(\d{4})(\d\d)(\d\d).*/, '$1-$2-$3') : ''}.</div>
    <div className="buttons">
      <button type="button" aria-label={'Show ' + p.name} onClick={show}>Show</button>
      <button type="button" aria-label={'Update ' + p.name} disabled={busy} onClick={() => post('offline/packs', { replace: p.id })}>Update</button>
      <button type="button" aria-label={(sure ? 'Really delete ' : 'Delete ') + p.name} className={sure ? 'urgent' : ''} onBlur={() => setSure(false)} onClick={() => (sure ? post('offline/packs/' + p.id + '/delete') : setSure(true))}>{sure ? 'Really delete' : 'Delete'}</button>
    </div>
  </li>;
}

const WANTED: [string, string][] = [['Sun and Kp', 'solar'], ['Orbit of the space station', 'sats/stations'], ['Orbits of amateur satellites', 'sats/amateur'], ['Satellite frequencies', 'transmitters'], ['Repeaters', 'repeaters'], ['VHF coverage, 2 m', 'coverage?band=2m'], ['UHF coverage, 70 cm', 'coverage?band=70cm']];
function GetReady() {
  const configured = useStore((s) => s.configured);
  const [got, setGot] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setGot({});
    // One after another, through the usual cache, so that no source is asked more often than usual.
    for (const [name, path] of WANTED) {
      const r = await api(path).then(() => {
        const stale = replies.get(routeKey(path))?.stale ?? [];
        return stale.length ? { ok: false, text: 'Old copy, ' + ageText(Math.min(...stale.map(([, at]) => at)), Date.now()) } : { ok: true, text: 'Ready' };
      }, (e) => ({ ok: false, text: String(e.message) }));
      setGot((g) => ({ ...g, [name]: r }));
    }
    setBusy(false);
  };
  return <>
    <h3>Data</h3>
    <p>Fetches the slow data that stays useful for days. The emergency view has its own button for weather and range.</p>
    <div className="buttons"><button type="button" disabled={busy || !configured} onClick={run}>{busy ? 'Fetching…' : 'Get data ready'}</button></div>
    {configured ? null : <p className="dim">Enter your station first.</p>}
    <ul className="list" role="status">{WANTED.filter(([name]) => got[name]).map(([name]) => <li key={name}>{got[name].ok ? '✓ ' : ''}{name}<small className={got[name].ok ? '' : 'err'}>{got[name].text}</small></li>)}</ul>
  </>;
}
