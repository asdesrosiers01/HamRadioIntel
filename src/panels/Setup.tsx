import { SECTIONS } from '../../shared/features/index.ts';
import type { Group } from '../../shared/sections.ts';
import { useStore } from '../store.ts';
import { SectionForm } from './SectionForm.tsx';
import { Slot } from './Slot.tsx';
import { StationForm } from './StationForm.tsx';

const GROUPS: [Group, string][] = [['alerts', 'Alerts'], ['links', 'Radios and programs'], ['features', 'Features'], ['access', 'Access']];
export function Setup() {
  const warnings = useStore((s) => s.warnings);
  return <div className="stack">
    {warnings.length ? <div className="note" role="status">{warnings.map((w) => <p key={w}>{w}</p>)}</div> : null}
    <StationForm />
    {GROUPS.map(([g, name]) => {
      const list = SECTIONS.filter((s) => s.group === g && s.fields.length);
      return list.length ? <section key={g}><h2>{name}</h2>{list.map((s) => <details key={s.id} className="fold"><summary>{s.title}</summary><SectionForm section={s} /></details>)}</section> : null;
    })}
    <Slot name="setup" />
  </div>;
}
