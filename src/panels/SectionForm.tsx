// Draws the form of any settings section from its list of fields.
import { useState } from 'react';
import { parseField, type Field, type Section, type Values } from '../../shared/sections.ts';
import { saveSection, useSection } from '../store.ts';

const fits = (f: Extract<Field, { type: 'num' }>) => 'From ' + f.min.toLocaleString() + ' to ' + f.max.toLocaleString() + '.';

function Input({ f, value, onChange }: { f: Field; value: any; onChange: (v: unknown) => void }) {
  const help = f.help ? <small>{f.help}</small> : null;
  switch (f.type) {
    case 'bool': return <div><label className="check"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />{f.label}</label>{help}</div>;
    case 'many': return <div role="group" aria-label={f.label} className="field"><span>{f.label}</span><div className="checks">{f.options.map(([v, name]) =>
      <label key={v}><input type="checkbox" checked={value.includes(v)} onChange={(e) => onChange(e.target.checked ? [...value, v] : value.filter((x: string) => x !== v))} />{name}</label>)}</div>{help}</div>;
    default: return <label className="field"><span>{f.label}{f.type === 'num' && f.unit ? ' (' + f.unit + ')' : ''}</span>
      {f.type === 'choice' ? <select value={value} onChange={(e) => onChange(e.target.value)}>{f.options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}</select>
        : f.type === 'num' ? <input inputMode="decimal" title={fits(f)} value={value} onChange={(e) => onChange(e.target.value)} />
        : f.type === 'time' ? <input type="time" value={value} onChange={(e) => onChange(e.target.value)} />
        : <input maxLength={f.max} value={value} onChange={(e) => onChange(e.target.value)} />}{help}</label>;
  }
}

export function SectionForm({ section: s }: { section: Section }) {
  const saved = useSection(s.id);
  // Only what was touched, so a change saved elsewhere still shows and is not undone.
  const [draft, setDraft] = useState<Values>({});
  const [msg, setMsg] = useState<{ text: string; bad?: boolean }>({ text: '' });
  const save = async () => {
    const patch: Values = {};
    for (const f of s.fields) {
      if (!Object.hasOwn(draft, f.key)) continue;
      const v = draft[f.key];
      const r = parseField(f, f.type === 'num' ? (String(v).trim() === '' ? NaN : Number(v)) : v);
      if ('error' in r) return setMsg({ text: r.error, bad: true });
      patch[f.key] = r.value;
    }
    try { await saveSection(s.id, patch); setDraft({}); setMsg({ text: 'Saved.' }); } catch (e: any) { setMsg({ text: e.message, bad: true }); }
  };
  if (!saved) return null;
  return <form className="section" role="group" aria-label={s.title} onSubmit={(e) => { e.preventDefault(); save(); }}>
    {s.note ? <p className="dim">{s.note}</p> : null}
    {s.fields.map((f) => <Input key={f.key} f={f} value={draft[f.key] ?? saved[f.key]} onChange={(v) => { setDraft({ ...draft, [f.key]: v }); setMsg({ text: '' }); }} />)}
    <div className="buttons"><button className="primary" aria-label={'Save ' + s.title} disabled={!Object.keys(draft).length}>Save</button><span role="status" className={msg.bad ? 'err' : ''}>{msg.text}</span></div>
  </form>;
}
