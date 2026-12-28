import { useState, type ReactNode } from 'react';
import { fromGrid, toGrid } from '../../shared/geo.ts';
import { decimal } from '../../shared/number.ts';
import type { Antenna, StationBasics as Station } from '../../shared/types.ts';
import { getMap } from '../map/current.ts';
import { api, edits, saveStation, send, setState, toast, useStore } from '../store.ts';

const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="field"><span>{label}</span>{children}</label>;
export function Num({ label, value, onChange, optional }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; optional?: boolean }) {
  const [text, setText] = useState(value === undefined ? '' : String(value));
  return <Field label={label}><input inputMode="decimal" required={!optional} value={text} onBlur={() => { const n = decimal(text); if (Number.isFinite(n)) setText(String(n)); }}
    onChange={(e) => {
      setText(e.target.value);
      const n = decimal(e.target.value);
      // The browser does not send the form while a field has such a message.
      e.target.setCustomValidity(e.target.value.trim() && !Number.isFinite(n) ? 'Enter only a number, such as 41.5' : '');
      onChange(Number.isFinite(n) ? n : undefined);
    }} /></Field>;
}
/** Quotes a CSV cell, and defuses spreadsheet formulas in names that came from the internet. */
const cell = (v: unknown) => { const s = String(v ?? ''); return '"' + (/^[=+@-]/.test(s) && !/^-?[0-9.]+$/.test(s) ? "'" : '') + s.replace(/"/g, '""') + '"'; };

export function StationForm() {
  const saved = useStore((s) => s.station)!;
  const configured = useStore((s) => s.configured);
  const [s, set] = useState<Station>(() => structuredClone(saved));
  /** What the form started from. Only what differs from it is sent, so a change saved elsewhere is not undone. */
  const [base, setBase] = useState(s);
  const [grid, setGrid] = useState(toGrid(saved.lat, saved.lon));
  const [rev, setRev] = useState(0);
  const [msg, setMsg] = useState('');
  const patch = (p: Partial<Station>) => set({ ...s, ...p });
  const link = <K extends keyof Station['integrations']>(k: K, p: Partial<Station['integrations'][K]>) => patch({ integrations: { ...s.integrations, [k]: { ...s.integrations[k], ...p } } });
  const ant = (i: number, p: Partial<Antenna>) => patch({ antennas: s.antennas.map((a, j) => (j === i ? { ...a, ...p } : a)) });
  const place = (lat: number, lon: number) => { set((x) => ({ ...x, lat, lon })); setGrid(toGrid(lat, lon)); setRev((r) => r + 1); };
  const save = async () => {
    // notify belongs to the Sky tab. Left out, it keeps its saved value.
    const { notify, ...mine } = s;
    const all = { ...mine, place: mine.place ?? '' };
    try { await saveStation(configured ? edits({ ...base, place: base.place ?? '' }, all) : all); setBase(s); setMsg('Saved.'); } catch (e: any) { setMsg(e.message); }
  };
  const importLog = async (f?: File) => {
    if (!f) return;
    try {
      const r: any = await send('log', 'POST', { adif: await f.text() });
      toast([r.added + ' added, ' + r.updated + ' updated.', r.noLocation && r.noLocation + ' have no location, so they are in the log but not on the map.', r.skipped && r.skipped + ' skipped (no callsign or date).', r.credits && r.credits + ' new LoTW credits.'].filter(Boolean).join(' '));
      setState({ layers: { ...layersNow(), log: true } });
    } catch (e: any) { toast(e.message); }
  };
  const layers = useStore((x) => x.layers);
  const layersNow = () => layers;
  const exportRepeaters = async () => {
    try {
      const rows = (await api<any[]>('repeaters?km=100')).filter((r) => r.up && r.mhz >= 28 && /fm|dmr|ysf|star|p25|nxdn/i.test(r.mode)).slice(0, 500);
      // CHIRP generic CSV.
      const head = 'Location,Name,Frequency,Duplex,Offset,Tone,rToneFreq,cToneFreq,DtcsCode,DtcsPolarity,Mode,TStep,Skip,Comment';
      const body = rows.map((r, i) => {
        const tone = /^[0-9]+([.][0-9]+)?$/.test(r.tone) ? Number(r.tone).toFixed(1) : '';
        return [i, r.call, r.mhz.toFixed(6), r.offset > 0 ? '+' : r.offset < 0 ? '-' : '', Math.abs(r.offset).toFixed(6), tone ? 'Tone' : '', tone || '88.5', '88.5', '023', 'NN', 'FM', '5.00', '', r.city + ' ' + r.mode + ' ' + Math.round(r.km) + ' km'].map((v, j) => (j === 3 ? v : cell(v))).join(',');
      });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([[head, ...body].join('\n')], { type: 'text/csv' }));
      a.download = 'repeaters-100km.csv';
      a.click();
      URL.revokeObjectURL(a.href);
      toast(rows.length + ' repeaters exported.');
    } catch (e: any) { toast(e.message); }
  };
  const I = s.integrations;
  return <form className="stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
    {!configured ? <p className="note">Enter your callsign and location to replace the example station.</p> : null}
    <section><h2>Station</h2>
      <Field label="Callsign"><input required value={s.callsign} onChange={(e) => patch({ callsign: e.target.value.toUpperCase() })} /></Field>
      <Field label="Place name"><input value={s.place ?? ''} onChange={(e) => patch({ place: e.target.value })} /></Field>
      <Field label="Grid square"><input value={grid} onChange={(e) => { setGrid(e.target.value); const p = e.target.value.length >= 4 ? fromGrid(e.target.value) : null; if (p) { set({ ...s, ...p }); setRev(rev + 1); } }} /></Field>
      <div className="two" key={'ll' + rev}><Num label="Latitude" value={s.lat} onChange={(v) => { if (v !== undefined) { patch({ lat: v }); setGrid(toGrid(v, s.lon)); } }} /><Num label="Longitude" value={s.lon} onChange={(v) => { if (v !== undefined) { patch({ lon: v }); setGrid(toGrid(s.lat, v)); } }} /></div>
      <button type="button" onClick={() => { toast('Click your location on the map.'); getMap()?.once('click', (e) => place(Math.round(e.lngLat.lat * 1e4) / 1e4, Math.round(e.lngLat.wrap().lng * 1e4) / 1e4)); }}>Pick on map</button>
      <p className="dim">Stored only on this computer. Weather services get it rounded to about 10 km; spotting services get your callsign and grid square. The coverage, aircraft and air quality layers tell other services roughly which area you look at; the README lists them all.</p>
    </section>
    <section><h2>Radios</h2>{s.radios.map((r, i) => <fieldset key={r.id}>
      <Field label="Name"><input required value={r.name} onChange={(e) => patch({ radios: s.radios.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} /></Field>
      <div className="two"><Field label="Bands"><input value={r.bands} onChange={(e) => patch({ radios: s.radios.map((x, j) => (j === i ? { ...x, bands: e.target.value } : x)) })} /></Field>
        <Num label="Power (W)" value={r.powerW} onChange={(v) => patch({ radios: s.radios.map((x, j) => (j === i ? { ...x, powerW: v as number } : x)) })} /></div>
      <button type="button" onClick={() => patch({ radios: s.radios.filter((_, j) => j !== i) })}>Remove</button></fieldset>)}
      <button type="button" onClick={() => patch({ radios: [...s.radios, { id: 'r' + Date.now(), name: '', bands: '2m / 70cm', powerW: 50 }] })}>Add radio</button></section>
    <section><h2>Antennas</h2><p className="dim">The first HF and first VHF/UHF antenna drive the coverage maps.</p>{s.antennas.map((a, i) => <fieldset key={a.id}>
      <Field label="Name"><input required value={a.name} onChange={(e) => ant(i, { name: e.target.value })} /></Field>
      <div className="two">
        <Field label="Type"><select value={a.type} onChange={(e) => ant(i, { type: e.target.value as Antenna['type'] })}><option value="wire">Wire or dipole</option><option value="vertical">Vertical</option><option value="collinear">Omni collinear</option><option value="yagi">Beam</option></select></Field>
        <Field label="Used for"><select value={a.use} onChange={(e) => ant(i, { use: e.target.value as 'hf' | 'vhf' })}><option value="hf">HF</option><option value="vhf">VHF/UHF</option></select></Field>
        <Num label="Height (m)" value={a.heightM} onChange={(v) => ant(i, { heightM: v as number })} />
        <Num label="Far end height (m)" optional value={a.endHeightM} onChange={(v) => ant(i, { endHeightM: v })} />
        <Num label="Direction (°)" optional value={a.azimuthDeg} onChange={(v) => ant(i, { azimuthDeg: v })} />
        <Num label="Ground slope that way (°)" optional value={a.groundSlopeDeg} onChange={(v) => ant(i, { groundSlopeDeg: v })} />
        <Num label="Gain (dBi)" value={a.gainDbi} onChange={(v) => ant(i, { gainDbi: v as number })} />
        <Num label="Losses (dB)" optional value={a.lossDb} onChange={(v) => ant(i, { lossDb: v })} />
        {a.use === 'vhf' ? <Num label="70 cm gain (dBi)" optional value={a.gainDbi70cm} onChange={(v) => ant(i, { gainDbi70cm: v })} /> : null}
      </div>
      <button type="button" onClick={() => patch({ antennas: s.antennas.filter((_, j) => j !== i) })}>Remove</button></fieldset>)}
      <button type="button" onClick={() => patch({ antennas: [...s.antennas, { id: 'a' + Date.now(), name: '', type: 'wire', use: 'hf', heightM: 10, gainDbi: 2, lossDb: 1 }] })}>Add antenna</button></section>
    <section><h2>Radio links</h2>
      <fieldset><label className="check"><input type="checkbox" checked={I.rigctld.enabled} onChange={(e) => link('rigctld', { enabled: e.target.checked })} />HF radio through Hamlib rigctld</label>
        {I.rigctld.enabled ? <><div className="two"><Field label="Host"><input value={I.rigctld.host} onChange={(e) => link('rigctld', { host: e.target.value })} /></Field><Num label="Port" value={I.rigctld.port} onChange={(v) => link('rigctld', { port: v as number })} /></div>
          <label className="check"><input type="checkbox" checked={I.rigctld.allowTune} onChange={(e) => link('rigctld', { allowTune: e.target.checked })} />Let me tune the radio from spots</label></> : null}</fieldset>
      <fieldset><label className="check"><input type="checkbox" checked={I.wsjtx.enabled} onChange={(e) => link('wsjtx', { enabled: e.target.checked })} />WSJT-X decodes</label>
        {I.wsjtx.enabled ? <div className="two"><Num label="UDP port" value={I.wsjtx.port} onChange={(v) => link('wsjtx', { port: v as number })} /><Field label="Multicast group (optional)"><input value={I.wsjtx.multicast ?? ''} onChange={(e) => link('wsjtx', { multicast: e.target.value || undefined })} /></Field></div> : null}
        {I.wsjtx.enabled && I.wsjtx.multicast ? <label className="check"><input type="checkbox" checked={!!I.wsjtx.otherComputers} onChange={(e) => link('wsjtx', { otherComputers: e.target.checked })} />Also accept WSJT-X on other computers. Any device on your network can then add contacts.</label> : null}</fieldset>
      <fieldset><label className="check"><input type="checkbox" checked={I.meshcore.enabled} onChange={(e) => link('meshcore', { enabled: e.target.checked })} />MeshCore companion radio</label>
        {I.meshcore.enabled ? <div className="two"><Field label="Connection"><select value={I.meshcore.transport} onChange={(e) => link('meshcore', { transport: e.target.value as 'serial' | 'tcp' })}><option value="serial">USB</option><option value="tcp">Wi-Fi</option></select></Field>
          {I.meshcore.transport === 'serial' ? <Field label="Serial port"><input placeholder="COM5" value={I.meshcore.path ?? ''} onChange={(e) => link('meshcore', { path: e.target.value })} /></Field>
            : <><Field label="Address"><input value={I.meshcore.host ?? ''} onChange={(e) => link('meshcore', { host: e.target.value })} /></Field><Num label="Port" value={I.meshcore.port ?? 5000} onChange={(v) => link('meshcore', { port: v })} /></>}</div> : null}</fieldset>
    </section>
    <div className="save"><button className="primary">Save station</button><span role="status">{msg}</span></div>
    <section><h2>Logbook and repeaters</h2>
      <Field label="Import ADIF log"><input type="file" accept=".adi,.adif" onChange={(e) => importLog(e.target.files?.[0])} /></Field>
      <button type="button" onClick={exportRepeaters}>Export repeaters within 100 km (CHIRP CSV)</button></section>
  </form>;
}
