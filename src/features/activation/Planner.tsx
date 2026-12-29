import { useEffect, useState } from 'react';
import { PIN, PLAN_MODES, REPEATER_RULE, RULES, cardText, chirpCsv, isFm, planLines, restore, shiftText, splitText, sunText, toneText, utcInput, utcTime, type Chosen, type OutlookReply, type ParksReply, type Plan, type PlanMode } from '../../../shared/activation.ts';
import type { Settings } from '../../../shared/features/activation.ts';
import { section } from '../../../shared/features/activation.ts';
import { decimal } from '../../../shared/number.ts';
import { parsePlace } from '../../../shared/planner.ts';
import { WORDS } from '../../../shared/reach.ts';
import { flyTo } from '../../map/current.ts';
import { ago } from '../../map/kit.ts';
import { Age } from '../../panels/Age.tsx';
import { Seg, heat } from '../../panels/Conditions.tsx';
import { api, getState, send, setState, toast, useApi, useSection } from '../../store.ts';
import { redraw, setTarget } from './state.ts';

const KEY = 'hri-activation';
const LIST = 'https://pota.app/all_parks_ext.csv';
const TERRAIN = 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md';
export const parkLink = (ref: string) => 'https://pota.app/park/' + encodeURIComponent(ref);
const Out = ({ to, children }: { to: string; children: string }) => <a href={to} target="_blank" rel="noopener noreferrer">{children}</a>;
const wind = (deg: number) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
const local = (t: number) => new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const kept = (): Chosen => { let t: string | null = null; try { t = localStorage.getItem(KEY); } catch { /* blocked */ } return restore(t, Date.now()); };
function saveFile(name: string, type: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function Planner() {
  const [open, setOpen] = useState(false);
  return <section><details onToggle={(e) => setOpen(e.currentTarget.open)}><summary>Plan a park activation</summary>{open ? <Body /> : null}</details></section>;
}

function Body() {
  const set = useSection<Settings>('activation');
  const [c, setC] = useState(kept);
  const [q, setQ] = useState('');
  const [asked, setAsked] = useState('');
  const [mode, setMode] = useState<PlanMode>('SSB');
  const [watts, setWatts] = useState(String(set.powerW));
  const [antenna, setAntenna] = useState<string>(set.antenna);
  const [spot, setSpot] = useState(c.spot);
  const change = (p: Partial<Chosen>) => setC((x) => ({ ...x, ...p }));
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* blocked */ } }, [c]);
  useEffect(() => { const t = setTimeout(() => setAsked(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  useEffect(() => { const t = setTimeout(() => change({ spot }), 500); return () => clearTimeout(t); }, [spot]);
  const list = useApi<ParksReply>('activation/parks' + (asked ? '?q=' + encodeURIComponent(asked) : ''));
  const listed = list.data?.listed ?? 0;
  const typed = parsePlace(c.spot);
  const power = decimal(watts);
  const bad = c.spot.trim() && !typed ? 'Enter a grid square, or two numbers such as 50, 10.' : !(power >= 0.1 && power <= 1500) ? 'Enter a power from 0.1 to 1500 W.' : '';
  // A park needs the list on the server; a typed position does not.
  const where = [c.park && listed ? 'ref=' + encodeURIComponent(c.park.ref) : '', typed ? 'lat=' + typed.lat + '&lon=' + typed.lon : ''].filter(Boolean).join('&');
  const path = where && !bad ? 'activation/plan?' + where + '&start=' + new Date(c.start).toISOString() + '&hours=' + c.hours + '&mode=' + mode + '&watts=' + power + '&antenna=' + antenna : null;
  const load = async (f?: File) => {
    if (!f) return;
    if (f.size > 30e6) return toast('That file is over 30 MB, so it is not the park list.');
    try {
      const r: any = await send('activation/parks/import', 'POST', { csv: await f.text(), savedAt: f.lastModified });
      toast(r.listed.toLocaleString() + ' parks loaded.' + (r.skipped ? ' ' + r.skipped.toLocaleString() + ' closed or without a position were left out.' : ''));
      list.reload();
      redraw('actparks');
    } catch (e: any) { toast(e.message); }
  };
  const days = list.data?.at ? Math.floor((Date.now() - list.data.at) / 86400000) : 0;
  const picker = (label: string) => <label className="field"><span>{label}</span><input type="file" accept=".csv,text/csv" onChange={(e) => { load(e.target.files?.[0]); e.target.value = ''; }} /></label>;
  return <div className="stack">
    {list.error && !list.data ? <p className="err">{list.error}</p> : null}
    {list.data && !listed ? <div className="note"><p>To search parks, <Out to={LIST}>save the list from pota.app</Out> (about 11 MB), then choose the saved file here. Without it you can still plan by position.</p>{picker('Park list file')}</div> : null}
    {c.park && listed ? <div className="row"><span><Out to={parkLink(c.park.ref)}>{c.park.ref + ' ' + c.park.name}</Out><br /><span className="dim">{c.park.where}</span></span><button type="button" onClick={() => change({ park: null })}>Choose another</button></div>
      : listed ? <>
        <label className="field"><span>Park reference or name</span><input type="search" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        {list.data!.parks.length ? <ul className="spots" style={{ maxHeight: 260, overflowY: 'auto' }}>{list.data!.parks.map((p) => <li key={p.ref}><button type="button" className="spot" onClick={() => change({ park: { ref: p.ref, name: p.name, where: p.where, lat: p.lat, lon: p.lon } })}>
          <b>{p.ref}</b><span>{p.name}</span><span className="wide dim">{[p.where, p.km === null ? '' : Math.round(p.km).toLocaleString() + ' km ' + wind(p.bearing!)].filter(Boolean).join(' · ')}</span></button></li>)}</ul>
          : <p className="dim">{asked ? 'No park matches.' : 'No park within ' + set.radiusKm + ' km. Search by name, or change the distance under Setup, Park activations.'}</p>}
        {list.data!.matches > list.data!.parks.length ? <p className="dim">Showing {list.data!.parks.length} of {list.data!.matches.toLocaleString()}.</p> : null}
      </> : null}
    <label className="field"><span>{c.park && listed ? 'Exact spot, if not the pin (grid square or lat, lon)' : 'Or a position (grid square or lat, lon)'}</span><input value={spot} placeholder="JO50ab or 50.1, 10.2" onChange={(e) => setSpot(e.target.value)} /></label>
    <div className="two">
      <label className="field"><span>Start, UTC</span><input type="datetime-local" value={utcInput(c.start)} onChange={(e) => { const t = Date.parse(e.target.value + 'Z'); if (Number.isFinite(t)) change({ start: t }); }} /></label>
      <label className="field"><span>Hours</span><select value={c.hours} onChange={(e) => change({ hours: Number(e.target.value) })}>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></label>
    </div>
    <p className="dim">{local(c.start)} on this computer's clock.</p>
    <div className="two">
      <label className="field"><span>Power, W</span><input inputMode="decimal" value={watts} onChange={(e) => setWatts(e.target.value)} /></label>
      <label className="field"><span>Antenna</span><select value={antenna} onChange={(e) => setAntenna(e.target.value)}>{section.fields[2].options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
    </div>
    <Seg label="Mode" value={mode} options={[...PLAN_MODES]} onChange={(v) => setMode(v as PlanMode)} />
    {bad ? <p className="err">{bad}</p> : path ? <Result key={path} path={path} vhf={set.vhf} /> : <p className="dim">Choose a park or enter a position.</p>}
    {listed ? <><p className="dim">Park list of {new Date(list.data!.at!).toLocaleDateString()}, {listed.toLocaleString()} parks.{days > 90 ? ' This list is ' + days + ' days old.' : ''} <Out to={LIST}>Get a new list</Out></p>{picker('Replace the list')}</> : null}
    <p className="dim">Park list: Parks on the Air (pota.app). Not affiliated with or endorsed by POTA. Repeaters: hearham.com. Terrain: <Out to={TERRAIN}>Tilezen and others</Out>.</p>
  </div>;
}

type Checked = { path: string; data?: OutlookReply; error?: string };
/** Kept outside the component, so that changing the mode does not throw away a list that took a minute. */
let checked: Checked | null = null;

function Result({ path, vhf }: { path: string; vhf: string }) {
  const r = useApi<Plan>(path, 600);
  const d = r.data;
  const [hour, setHour] = useState(0);
  const [busy, setBusy] = useState(false);
  const [, again] = useState(0);
  const pota = useApi<any[]>(d?.park ? 'pota' : null, 60);
  useEffect(() => { if (d) setTarget({ lat: d.position.lat, lon: d.position.lon, t: d.hours[hour].t, watts: d.watts, antenna: d.antenna }); }, [d, hour]);
  if (!d) return r.error ? <p className="err" role="alert">{r.error}</p> : <p className="dim" role="status">Working it out…</p>;
  const ask = 'activation/repeaters?lat=' + d.position.lat + '&lon=' + d.position.lon + '&vhf=' + vhf;
  const rep = checked?.path === ask ? checked : null;
  const check = async () => {
    setBusy(true);
    try { checked = { path: ask, data: await api<OutlookReply>(ask) }; } catch (e: any) { checked = { path: ask, error: e.message }; }
    setBusy(false);
    again((n) => n + 1);
  };
  const on = d.park ? (pota.data ?? []).filter((s) => s.ref === d.park!.ref) : [];
  const name = (d.park?.ref ?? d.position.grid) + '-' + new Date(d.start).toISOString().slice(0, 10);
  const repeaters = rep?.data?.repeaters ?? null;
  const show = () => { setState({ layers: { ...getState().layers, actcover: true } }); flyTo(d.position.lat, d.position.lon, 4); };
  return <>
    {on.map((s) => <p key={s.call + s.khz}>On the air now: <b>{s.call}</b> {s.khz} kHz {s.mode}, {ago(s.time)}</p>)}
    {d.utcSplit ? <p className="note">{splitText(d.utcSplit)}</p> : null}
    <h3>Best bands, {d.mode}</h3>
    <Age late={r.late} />
    <ul className="list">{planLines(d.hours).map((l) => <li key={l}>{l}</li>)}</ul>
    {d.basisOk ? null : <p className="note">There is no recent solar data, so these figures are a guess.</p>}
    <div className="scroll"><table className="plain"><caption className="dim">Chance in % that one station picked at random copies you: near / mid / far</caption>
      <thead><tr><th scope="col">Band</th>{d.hours.map((h, i) => <th scope="col" key={h.t}><button type="button" aria-pressed={i === hour} aria-label={'Use ' + utcTime(h.t) + ' UTC for the map'} onClick={() => setHour(i)}>{utcTime(h.t)}</button></th>)}</tr></thead>
      <tbody>{d.hours[0].bands.map((b, i) => <tr key={b.id}><th scope="row">{b.id}</th>{d.hours.map((h) => { const x = h.bands[i]; return <td key={h.t} style={{ whiteSpace: 'nowrap', fontWeight: h.best === x.id ? 700 : 400 }}>{[x.near, x.mid, x.far].map((v, j) => <span key={j} style={{ ...heat(v), padding: '1px 4px', borderRadius: 3 }}>{v}{j < 2 ? <span aria-hidden="true"> /</span> : null}</span>)}</td>; })}</tr>)}</tbody></table></div>
    <p className="dim">Near is 150 to 300 km, mid 600 to 1000 km, far 1500 to 2500 km. Many stations look for parks, so low figures can still bring contacts. An estimate without ground wave or sporadic E. 60 m is shown but never recommended, because its rules differ by country. <b>Bands are not checked against your licence.</b>{d.hours.some((h) => h.climatology) ? ' Hours more than 8 h ahead rest on typical conditions.' : ''}</p>
    <ul className="list">{d.shifts.map((s) => <li key={s.name + s.start}>{shiftText(s)}</li>)}{d.sun.map((s) => <li key={s.time}>{sunText(s)}</li>)}</ul>
    <p>{RULES} {PIN}{d.pinKm !== null ? ' Your spot is ' + (d.pinKm < 10 ? d.pinKm.toFixed(1) : Math.round(d.pinKm).toLocaleString()) + ' km from the pin.' : ''}</p>
    <h3>Repeaters from the park</h3>
    {rep?.data ? <>
      {rep.data.stale ? <p className="note">The repeater list could not be refreshed. It is from {new Date(rep.data.listAt).toLocaleDateString()}.</p> : null}
      {rep.data.missingTerrain ? <p className="note">Some terrain could not be downloaded.</p> : null}
      {repeaters!.length ? <ul className="passes">{repeaters!.map((x, i) => <li key={x.call + x.mhz + i}><div><span><b>{x.call}</b> <span className="num">{x.mhz.toFixed(4)} {x.offset > 0 ? '+' : '-'}</span> {toneText(x.tone)}</span><b>{WORDS[x.result]}</b></div><div className="dim">{[x.mode, x.city, Math.round(x.km) + ' km ' + wind(x.bearing), x.note].filter(Boolean).join(', ')}</div></li>)}</ul> : <p className="dim">No 2 m or 70 cm repeater is listed within 50 km.</p>}
      {rep.data.matches > repeaters!.length ? <p className="dim">Only the nearest {repeaters!.length} of {rep.data.matches}.</p> : null}
      <p className="dim">For a {vhf === 'mobile' ? '50 W mobile' : '5 W handheld'} among trees. Repeater positions and heights are approximate, so a hilltop site can be better than shown. Not compared with contacts on the air.</p>
    </> : <>
      {rep?.error ? <p className="err" role="alert">{rep.error}</p> : null}
      <p className="dim">This downloads about 10 MB of terrain for a new area. The terrain server (AWS) sees which area of about 15 km you plan for.</p>
    </>}
    {!rep?.data || rep.data.missingTerrain ? <button type="button" disabled={busy} onClick={check}>{busy ? 'Reading terrain…' : rep ? 'Try again' : 'Check repeaters'}</button> : null}
    <p className="dim">{REPEATER_RULE}</p>
    <div className="buttons">
      <button type="button" onClick={show}>Show on map</button>
      <button type="button" onClick={() => saveFile('activation-' + name + '.txt', 'text/plain;charset=utf-8', cardText(d, repeaters, local, Date.now()))}>Save card</button>
      <button type="button" disabled={!repeaters?.some((x) => isFm(x.mode))} onClick={() => saveFile('repeaters-' + name + '.csv', 'text/csv', chirpCsv(repeaters!))}>Save repeaters (CHIRP)</button>
    </div>
    <p className="dim">The card shows where and when you will be. Share it with care.</p>
  </>;
}
