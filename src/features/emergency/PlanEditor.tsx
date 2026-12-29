import { useEffect, useRef, useState } from 'react';
import { MAX_ROWS, newRow, planWarnings, simplexRow, type Plan, type PlanRow } from '../../../shared/emergency.ts';

/** Frequencies are typed, so they stay text until the plan is saved. */
type Draft = PlanRow & { rx: string; tx: string };
const mhz = (hz: number | null) => (hz === null ? '' : String(hz / 1e6));
const toDraft = (r: PlanRow): Draft => ({ ...r, rx: mhz(r.rxHz), tx: mhz(r.txHz) });
const hz = (s: string, where: string): number | null => {
  const t = s.trim().replace(',', '.');
  if (!t) return null;
  if (!/^\d+(\.\d{1,6})?$/.test(t)) throw new Error(where + ' is not a frequency in MHz');
  return Math.round(Number(t) * 1e6);
};
const toRow = ({ rx, tx, ...r }: Draft, i: number): PlanRow => { const t = hz(tx, 'Row ' + (i + 1) + ': TX'); return { ...r, rxHz: hz(rx, 'Row ' + (i + 1) + ': RX'), txHz: t, txUnknown: t === null && r.txUnknown }; };
const id = () => Math.random().toString(36).slice(2, 12);
const WX = [162.4, 162.425, 162.45, 162.475, 162.5, 162.525, 162.55];

export function PlanEditor({ plan, message, save, cancel }: { plan: Plan; message: string; save: (p: Plan) => Promise<boolean>; cancel: () => void }) {
  const [head, setHead] = useState(plan);
  const [rows, setRows] = useState(() => plan.rows.map(toDraft));
  const [error, setError] = useState('');
  const [sure, setSure] = useState(false);
  const box = useRef<HTMLElement>(null);
  useEffect(() => { box.current?.focus(); }, []);
  const built = () => ({ ...head, rows: rows.map(toRow) });
  let changed = true;
  let warnings: string[] = [];
  try { const b = built(); changed = JSON.stringify(b) !== JSON.stringify(plan); warnings = planWarnings(b, Date.now()); } catch { /* still typing */ }
  useEffect(() => { if (!changed) return; const f = (e: BeforeUnloadEvent) => e.preventDefault(); addEventListener('beforeunload', f); return () => removeEventListener('beforeunload', f); }, [changed]);
  const leave = () => { if (changed && !sure) setSure(true); else cancel(); };
  const set = (i: number, p: Partial<Draft>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));
  const put = (r: PlanRow) => setRows([...rows, { ...toDraft(r), ch: r.ch || String(Math.max(0, ...rows.map((x) => Number(x.ch) || 0)) + 1) }]);
  const move = (i: number, by: number) => { const next = [...rows]; [next[i], next[i + by]] = [next[i + by], next[i]]; setRows(next); };
  const submit = async () => { try { setError(''); await save(built()); } catch (e: any) { setError(e.message); } };
  const text = (k: 'incident' | 'preparedBy' | 'page', label: string, max: number) => <label className="field"><span>{label}</span><input value={head[k]} maxLength={max} onChange={(e) => setHead({ ...head, [k]: e.target.value })} /></label>;
  const when = (k: 'from' | 'to', label: string) => <label className="field"><span>{label}</span><input type="datetime-local" value={head[k]} onChange={(e) => setHead({ ...head, [k]: e.target.value })} /></label>;
  const cell = (r: Draft, i: number, k: 'zone' | 'ch' | 'function' | 'name' | 'assignment' | 'rx' | 'tx' | 'rxTone' | 'txTone' | 'remarks', label: string, size: number, max: number) =>
    <td><input aria-label={label + ', row ' + (i + 1)} size={size} maxLength={max} inputMode={k === 'rx' || k === 'tx' ? 'decimal' : undefined} value={r[k]} onChange={(e) => set(i, { [k]: e.target.value })} /></td>;
  const width = (r: Draft, i: number, k: 'rxWidth' | 'txWidth', label: string) => <td><select aria-label={label + ', row ' + (i + 1)} value={r[k]} onChange={(e) => set(i, { [k]: e.target.value as PlanRow['rxWidth'] })}><option value="">-</option><option>N</option><option>W</option></select></td>;
  const full = rows.length >= MAX_ROWS;
  return <section className="em-edit" aria-label="Edit the radio plan" ref={box} tabIndex={-1} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); leave(); } }}>
    <h2>Edit the radio plan</h2>
    <div className="em-head">{text('incident', 'Incident name', 60)}{when('from', 'Operational period from')}{when('to', 'to')}<label className="field"><span>Time zone</span><input value={head.zoneName} maxLength={64} onChange={(e) => setHead({ ...head, zoneName: e.target.value })} /></label>{text('preparedBy', 'Prepared by', 60)}{text('page', 'IAP page', 8)}</div>
    <div className="scroll"><table className="em-table"><caption>Frequencies in MHz. Leave TX empty for receive only. N is narrow, W is wide. Mode: A analog, D digital, M mixed.</caption>
      <thead><tr>{['Zone', 'Ch', 'Function', 'Channel name', 'Assignment', 'RX', 'N/W', 'RX tone', 'TX', 'N/W', 'TX tone', 'Mode', 'Remarks', ''].map((h, i) => <th scope="col" key={i}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={r.id}>
        {cell(r, i, 'zone', 'Zone', 3, 6)}{cell(r, i, 'ch', 'Channel', 2, 4)}{cell(r, i, 'function', 'Function', 9, 24)}{cell(r, i, 'name', 'Name', 16, 40)}{cell(r, i, 'assignment', 'Assignment', 10, 40)}
        {cell(r, i, 'rx', 'RX frequency', 9, 12)}{width(r, i, 'rxWidth', 'RX width')}{cell(r, i, 'rxTone', 'RX tone', 6, 12)}
        <td><input aria-label={'TX frequency, row ' + (i + 1)} size={9} maxLength={12} inputMode="decimal" value={r.tx} onChange={(e) => set(i, { tx: e.target.value })} />{r.tx.trim() ? null : <label className="em-unknown"><input type="checkbox" checked={r.txUnknown} aria-label={'TX not known, row ' + (i + 1)} onChange={(e) => set(i, { txUnknown: e.target.checked })} />Not known</label>}</td>
        {width(r, i, 'txWidth', 'TX width')}{cell(r, i, 'txTone', 'TX tone', 6, 12)}
        <td><select aria-label={'Mode, row ' + (i + 1)} value={r.mode} onChange={(e) => set(i, { mode: e.target.value as PlanRow['mode'] })}><option>A</option><option>D</option><option>M</option></select></td>
        {cell(r, i, 'remarks', 'Remarks', 18, 120)}
        <td className="em-moves"><button type="button" disabled={!i} aria-label={'Move row ' + (i + 1) + ' up'} onClick={() => move(i, -1)}>↑</button><button type="button" disabled={i === rows.length - 1} aria-label={'Move row ' + (i + 1) + ' down'} onClick={() => move(i, 1)}>↓</button><button type="button" disabled={full} aria-label={'Copy row ' + (i + 1)} onClick={() => setRows([...rows.slice(0, i + 1), { ...r, id: id(), ch: '' }, ...rows.slice(i + 1)])}>Copy</button><button type="button" aria-label={'Delete row ' + (i + 1)} onClick={() => setRows(rows.filter((_, k) => k !== i))}>Delete</button></td></tr>)}</tbody></table></div>
    <div className="buttons"><button type="button" disabled={full} onClick={() => put(newRow(id()))}>Add a channel</button><button type="button" disabled={full} onClick={() => put(simplexRow(id(), 146520000))}>Add 146.520 simplex</button><button type="button" disabled={full} onClick={() => put(simplexRow(id(), 446000000))}>Add 446.000 simplex</button>
      <select aria-label="Add a weather radio channel" disabled={full} value="" onChange={(e) => put(newRow(id(), { function: 'Weather', name: 'NOAA Weather Radio', rxHz: Math.round(Number(e.target.value) * 1e6), rxWidth: 'W', remarks: 'Receive only' }))}><option value="" disabled>Add weather radio</option>{WX.map((f) => <option key={f} value={f}>{f.toFixed(3)}</option>)}</select></div>
    <label className="field"><span>Special instructions</span><textarea rows={3} maxLength={1500} value={head.instructions} onChange={(e) => setHead({ ...head, instructions: e.target.value })} /></label>
    {warnings.length ? <ul className="em-warn">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul> : null}
    <p className="dim">Check that every channel is allowed by your licence. The program knows band edges only.</p>
    {error || (message && !/another page/.test(message)) ? <p className="err" role="alert">{error || message}</p> : null}
    {/another page/.test(message) ? <p className="err" role="alert">{message} Cancel shows that version, and your changes here are lost. Save again to replace it with yours.</p> : null}
    {sure ? <p className="note" role="alert">Your changes are not saved. <button type="button" onClick={cancel}>Discard them</button> <button type="button" onClick={() => setSure(false)}>Keep editing</button></p> : null}
    <div className="buttons"><button type="button" className="primary" onClick={submit}>Save</button><button type="button" onClick={leave}>Cancel</button></div>
  </section>;
}
