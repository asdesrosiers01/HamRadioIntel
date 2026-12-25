// Settings are declared once as a list of fields. The parser, the limits and the Setup form all come
// from that list, so a feature never edits a shared form.

type Base = { key: string; label: string; help?: string; /** Turning this on opens a connection. */ connects?: boolean };
type Options = readonly (readonly [value: string, label: string])[];
export type Field = Base & (
  | { type: 'bool'; default: boolean }
  | { type: 'num'; default: number; min: number; max: number; step?: number; unit?: string }
  | { type: 'text'; default: string; max: number; /** Regular expression the whole text must match. */ pattern?: string }
  | { type: 'choice'; default: string; options: Options }
  | { type: 'many'; default: readonly string[]; options: Options }
  | { type: 'time'; default: string }
);
export type Group = 'alerts' | 'links' | 'features' | 'access';
/** Declare one with: export const section = { ... } as const satisfies Section */
export type Section = { id: string; title: string; group: Group; note?: string; fields: readonly Field[] };

type Value<F> =
  F extends { type: 'bool' } ? boolean :
  F extends { type: 'num' } ? number :
  F extends { type: 'choice'; options: readonly (readonly [infer V, string])[] } ? V :
  F extends { type: 'many'; options: readonly (readonly [infer V, string])[] } ? V[] :
  string;
/** The value type of a section declared "as const satisfies Section". */
export type SettingsOf<S extends Section> = { [F in S['fields'][number] as F['key']]: Value<F> };
export type Values = Record<string, unknown>;

export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The clean value of one field, or an error in plain words. */
export function parseField(f: Field, v: unknown): { value: unknown } | { error: string } {
  switch (f.type) {
    case 'bool': return typeof v === 'boolean' ? { value: v } : { error: f.label + ' must be on or off' };
    case 'num': return typeof v === 'number' && Number.isFinite(v) && v >= f.min && v <= f.max ? { value: v } : { error: f.label + ' must be a number from ' + f.min + ' to ' + f.max };
    case 'text': {
      if (typeof v !== 'string') return { error: f.label + ' must be text' };
      const s = v.trim();
      if (s.length > f.max) return { error: f.label + ' must be ' + f.max + ' characters or fewer' };
      // Text can end up in a line sent to another program, so line breaks are never allowed.
      if (/[\x00-\x1f\x7f]/.test(s) || (f.pattern && !new RegExp('^(?:' + f.pattern + ')$').test(s))) return { error: f.label + ' is not in the right form' };
      return { value: s };
    }
    case 'choice': return f.options.some(([o]) => o === v) ? { value: v } : { error: f.label + ' must be one of: ' + f.options.map((o) => o[1]).join(', ') };
    case 'many': return Array.isArray(v) && v.every((x) => f.options.some(([o]) => o === x)) ? { value: f.options.map(([o]) => o).filter((o) => v.includes(o)) } : { error: f.label + ' has a choice that is not on the list' };
    case 'time': return typeof v === 'string' && TIME.test(v) ? { value: v } : { error: f.label + ' must be a time such as 22:00' };
  }
}

export const defaultsOf = (s: Section): Values => Object.fromEntries(s.fields.map((f) => [f.key, f.type === 'many' ? [...f.default] : f.default]));

/**
 * strict: the first bad value throws, naming the field. Used when saving.
 * lenient: a bad value becomes its default, and every field that opens a connection becomes false, so a
 * damaged file never connects to anything by surprise. Used when loading.
 * A missing field takes its default in both modes. Unknown keys are left out.
 */
export function parseSection(s: Section, raw: unknown, mode: 'strict' | 'lenient'): { values: Values; warnings: string[] } {
  const values = defaultsOf(s);
  const warnings: string[] = [];
  const bad = (m: string) => { if (mode === 'strict') throw new Error(m); warnings.push(s.title + ': ' + m); };
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) bad('the saved settings are not readable');
  else for (const f of s.fields) {
    const v = raw && Object.hasOwn(raw, f.key) ? (raw as Values)[f.key] : undefined;
    if (v === undefined) continue;
    const r = parseField(f, v);
    if ('error' in r) bad(r.error); else values[f.key] = r.value;
  }
  if (warnings.length) for (const f of s.fields) if (f.connects) values[f.key] = false;
  return { values, warnings };
}
