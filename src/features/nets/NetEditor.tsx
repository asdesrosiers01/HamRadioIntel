// The user's own list: add, change, copy, remove, import and export.
import { useState } from 'react';
import { compareImport, DAYS, MONTHS, NET_TYPES, next, NTH, parseNets, schedule, type Net, type NetRule, type NetsReply } from '../../../shared/nets.ts';
import { send, toast } from '../../store.ts';
import { loadNets, setNets, useNets } from './NetsPanel.tsx';

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
const ZONES: string[] = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return []; } })();
const LINKS = [['ARRL net directory', 'https://www.arrl.org/arrl-net-directory-search'], ['Hurricane Watch Net', 'https://www.hwn.org/'], ['VoIP Hurricane Net', 'https://voipwx.net/']];

/** The form holds text as typed. It becomes a net only when saved. */
type Draft = { id: string; name: string; type: Net['type']; mhz: string; mode: string; tone: string; repeater: string; tz: string; kind: NetRule['kind']; days: number[]; nth: number[]; day: number; start: string; minutes: string; months: number[]; notes: string; link: string; remind: boolean };
const blank = (): Draft => ({ id: newId(), name: '', type: 'Club', mhz: '', mode: 'FM', tone: '', repeater: '', tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', kind: 'weekly', days: [], nth: [], day: 1, start: '19:00', minutes: '60', months: [], notes: '', link: '', remind: true });
const toDraft = (n: Net): Draft => ({
  ...blank(), id: n.id, name: n.name, type: n.type, mhz: n.mhz?.toString() ?? '', mode: n.mode ?? '', tone: n.tone ?? '', repeater: n.repeater ?? '', tz: n.tz, kind: n.rule.kind,
  ...(n.rule.kind === 'weekly' ? { days: n.rule.days } : n.rule.kind === 'monthly' ? { nth: n.rule.nth, day: n.rule.day } : {}),
  start: n.start, minutes: String(n.minutes), months: n.months ?? [], notes: n.notes ?? '', link: n.link ?? '', remind: n.remind,
});
/** Throws with a message that names a bad field. */
function toNet(d: Draft): Net {
  const { kind, days, nth, day, mhz, minutes, ...rest } = d;
  const rule = kind === 'weekly' ? { kind, days } : kind === 'monthly' ? { kind, nth, day } : { kind };
  const number = (s: string) => (s.trim() === '' ? undefined : Number(s));
  return parseNets([{ ...rest, rule, mhz: number(mhz), minutes: number(minutes) }])[0];
}

function Checks({ label, options, value, set }: { label: string; options: [number, string][]; value: number[]; set: (v: number[]) => void }) {
  return <div className="field" role="group" aria-label={label}><span>{label}</span><div className="nets-checks">{options.map(([n, text]) =>
    <label key={n}><input type="checkbox" checked={value.includes(n)} onChange={(e) => set(e.target.checked ? [...value, n] : value.filter((x) => x !== n))} />{text}</label>)}</div></div>;
}
const WEEKDAYS = DAYS.map((d, i): [number, string] => [i, d]);

function Form({ first, title, save, close }: { first: Draft; title: string; save: (n: Net) => Promise<void>; close: () => void }) {
  const [d, setD] = useState(first);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Draft>) => setD((o) => ({ ...o, ...p }));
  const line = (key: 'name' | 'mhz' | 'mode' | 'tone' | 'repeater' | 'tz' | 'start' | 'minutes' | 'link', label: string, more: object = {}) =>
    <label className="field"><span>{label}</span><input value={d[key]} onChange={(e) => set({ [key]: e.target.value })} {...more} /></label>;
  const submit = async () => {
    setError('');
    setBusy(true);
    try { await save(toNet(d)); close(); } catch (e: any) { setError(e.message.replace(/^Net 1(?: \(.{0,40}?\))?: /, 'Not saved: ')); setBusy(false); }
  };
  return <form onSubmit={(e) => { e.preventDefault(); if (!busy) void submit(); }}><fieldset>
    <h3>{title}</h3>
    {line('name', 'Name', { maxLength: 80 })}
    <div className="two">
      <label className="field"><span>Type</span><select value={d.type} onChange={(e) => set({ type: e.target.value as Net['type'] })}>{NET_TYPES.map((t) => <option key={t}>{t}</option>)}</select></label>
      <label className="field"><span>Meets</span><select value={d.kind} onChange={(e) => set({ kind: e.target.value as Draft['kind'] })}><option value="weekly">Every week</option><option value="monthly">Some weeks of the month</option><option value="activated">Only when activated</option></select></label>
    </div>
    {d.kind === 'weekly' ? <Checks label="Days" options={WEEKDAYS} value={d.days} set={(days) => set({ days })} /> : null}
    {d.kind === 'monthly' ? <>
      <Checks label="Weeks" options={NTH} value={d.nth} set={(nth) => set({ nth })} />
      <label className="field"><span>Day</span><select value={d.day} onChange={(e) => set({ day: Number(e.target.value) })}>{WEEKDAYS.map(([n, t]) => <option key={n} value={n}>{t}</option>)}</select></label>
    </> : null}
    {d.kind !== 'activated' ? <>
      <div className="two">{line('start', 'Start', { type: 'time' })}{line('minutes', 'Length (minutes)', { inputMode: 'numeric' })}</div>
      {line('tz', 'Time zone of the net', { list: 'nets-zones' })}
      <datalist id="nets-zones">{ZONES.map((z) => <option key={z} value={z} />)}</datalist>
      <Checks label="Only in these months (none ticked: all year)" options={MONTHS.map((m, i): [number, string] => [i + 1, m])} value={d.months} set={(months) => set({ months })} />
    </> : null}
    <div className="two">{line('mhz', 'Frequency (MHz)', { inputMode: 'decimal' })}{line('mode', 'Mode', { maxLength: 20 })}</div>
    <div className="two">{line('tone', 'Tone', { maxLength: 40 })}{line('repeater', 'Repeater', { maxLength: 80 })}</div>
    {line('link', 'Web page', { maxLength: 500, placeholder: 'https://' })}
    <label className="field"><span>Notes</span><textarea className="nets-text" rows={3} maxLength={1000} value={d.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
    {d.kind !== 'activated' ? <label className="check"><input type="checkbox" checked={d.remind} onChange={(e) => set({ remind: e.target.checked })} />Remind me before it starts</label> : null}
    {error ? <p className="err" role="alert">{error}</p> : null}
    <div className="buttons"><button className="primary" disabled={busy}>Save</button><button type="button" onClick={close}>Cancel</button></div>
  </fieldset></form>;
}

type Preview = { name: string; fresh: Net[]; same: number };
export function NetEditor() {
  const { data } = useNets();
  /** basis is the list as it was when the form was opened, so a change made elsewhere is noticed. */
  const [form, setForm] = useState<{ draft: Draft; title: string; basis: NetsReply } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  if (!data) return null;

  const put = async (basis: NetsReply, nets: Net[]) => {
    try { setNets(await send('nets', 'PUT', { rev: basis.rev, nets }) as NetsReply); } catch (e) { void loadNets(); throw e; }
    setError('');
  };
  const attempt = (job: Promise<void>) => job.catch((e) => setError(e.message));
  const open = (draft: Draft, title: string) => { setError(''); setForm({ draft, title, basis: data }); };
  const remove = (n: Net) => { if (confirm('Remove ' + n.name + '?')) void attempt(put(data, data.nets.filter((x) => x.id !== n.id))); };
  const read = async (f: File | undefined) => {
    if (!f) return;
    setError('');
    setPreview(null);
    try {
      if (f.size > 2_000_000) throw new Error('This file is too large for a list of nets');
      const text = await f.text();
      let raw: unknown;
      try { raw = JSON.parse(text); } catch { throw new Error('This is not a JSON file'); }
      setPreview({ name: f.name, ...compareImport(raw, data.nets, newId) });
    } catch (e: any) { setError(e.message); }
  };
  const add = async (p: Preview) => {
    // The list may have changed since the file was read.
    const { fresh } = compareImport(p.fresh, data.nets, newId);
    if (fresh.length) await put(data, [...data.nets, ...fresh]);
    setPreview(null);
    toast(fresh.length === 1 ? '1 net added.' : fresh.length + ' nets added.');
  };
  const exportFile = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ nets: data.nets }, null, 2) + '\n'], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nets.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  const now = Date.now();
  return <section>
    <h2>My nets</h2>
    {data.warning ? <p className="err">{data.warning}</p> : null}
    {data.nets.length ? <ul className="list">{data.nets.map((n) => <li key={n.id}>
      <b>{n.name}</b><small>{schedule(n)}{n.rule.kind !== 'activated' && !next(n, now) ? '. No coming date.' : ''}</small>
      <div className="buttons"><button onClick={() => open(toDraft(n), 'Change ' + n.name)}>Change</button><button onClick={() => open({ ...toDraft(n), id: newId(), name: (n.name + ' copy').slice(0, 80) }, 'Copy of ' + n.name)}>Copy</button><button onClick={() => remove(n)}>Remove</button></div>
    </li>)}</ul> : null}
    {form ? <Form key={form.draft.id} first={form.draft} title={form.title} close={() => setForm(null)} save={(n) => {
      const nets = form.basis.nets;
      return put(form.basis, nets.some((x) => x.id === n.id) ? nets.map((x) => (x.id === n.id ? n : x)) : [...nets, n]);
    }} /> : null}
    {form && form.basis.rev !== data.rev ? <p>Your nets changed after you opened this form. <button onClick={() => setForm({ ...form, basis: data })}>Use the new list and keep this form</button></p> : null}
    {error ? <p className="err" role="alert">{error}</p> : null}
    {preview ? <div className="note">
      <p>{preview.name}: {preview.fresh.length} new, {preview.same} the same.</p>
      {preview.fresh.length ? <p className="dim">{preview.fresh.slice(0, 10).map((n) => n.name).join(', ')}{preview.fresh.length > 10 ? ' and ' + (preview.fresh.length - 10) + ' more' : ''}</p> : null}
      <div className="buttons">{preview.fresh.length ? <button className="primary" onClick={() => void attempt(add(preview))}>Add {preview.fresh.length === 1 ? '1 net' : preview.fresh.length + ' nets'}</button> : null}<button onClick={() => setPreview(null)}>Close</button></div>
    </div> : null}
    <div className="buttons">
      <button onClick={() => open(blank(), 'New net')}>Add a net</button>
      <label className="nets-file">Import<input type="file" accept=".json,application/json" onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} /></label>
      {data.nets.length ? <button onClick={exportFile}>Export</button> : null}
    </div>
    <p className="dim">Find nets: {LINKS.map(([t, u], i) => <span key={u}>{i ? ', ' : ''}<a href={u} target="_blank" rel="noopener noreferrer">{t}</a></span>)}. The program does not read these sites.</p>
  </section>;
}
