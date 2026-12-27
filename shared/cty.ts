// Works out the country of a callsign from cty.dat by Jim Reisert AD1C. Nothing is looked up online.
// When it is not sure it says null: a wrong country would give a false alert.

export type Entity = { prefix: string; name: string; lat: number; lon: number };
export type Cty = {
  /** Without the entries that start with '*', which are not countries for DXCC. */
  entities: Entity[];
  exact: Map<string, Entity>;
  prefixes: Map<string, Entity>;
  /** Date of the file as YYYY-MM-DD, or ''. */
  date: string;
};
/** Primary prefix to ADIF country number and name. */
export type DxccTable = Record<string, { dxcc: number; name: string }>;
export type Country = { dxcc: number; name: string; how: 'exact' | 'prefix' };

export function parseCty(text: string): Cty {
  const out: Cty = { entities: [], exact: new Map(), prefixes: new Map(), date: '' };
  const re = /^([^:\n]+):\s*\d+:\s*\d+:\s*[A-Z]{2}:\s*(-?[\d.]+):\s*(-?[\d.]+):\s*-?[\d.]+:\s*(\S+):\s*$([^;]*);/gm;
  for (const m of text.matchAll(re)) {
    // Longitude is positive west in this file.
    const e: Entity = { name: m[1].trim(), lat: Number(m[2]), lon: 0 - Number(m[3]), prefix: m[4] };
    const real = !e.prefix.startsWith('*');
    if (real) out.entities.push(e);
    for (const raw of m[5].split(',')) {
      const a = raw.trim().replace(/\([^)]*\)|\[[^\]]*\]|<[^>]*>|\{[^}]*\}|~[^~]*~/g, '').toUpperCase();
      const ver = /^=VER(?:SION|(\d{4})(\d\d)(\d\d))$/.exec(a);
      if (ver) { if (ver[1]) out.date = ver[1] + '-' + ver[2] + '-' + ver[3]; continue; }
      if (!a || !real) continue;
      if (a.startsWith('=')) out.exact.set(a.slice(1), e); else out.prefixes.set(a, e);
    }
  }
  if (out.entities.length < 300) throw new Error('cty.dat could not be read');
  return out;
}

/** Words that differ between lists of countries are taken out, so that the names can be compared. */
export const plainName = (s: string) => s.normalize('NFD').toLowerCase().replace(/[\p{M}'`.]/gu, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
  .filter((w) => !['i', 'is', 'isl', 'isls', 'island', 'islands', 'the', 'of', 'and'].includes(w)).map((w) => ({ saint: 'st', republic: 'rep', federal: 'fed' })[w] ?? w).join(' ');

const WHOLE = /^(?=.*[A-Z])[A-Z0-9]{1,3}\d[A-Z0-9]*[A-Z]$/;
export const looksLikeCall = (s: string) => s.length >= 3 && s.length <= 12 && WHOLE.test(s);
/** Endings that say nothing about the country. */
const PLAIN = /^(P|M|A|QRP|\d|[A-Z]{3,})$/;
/** Endings that are used for beacons, rovers, lighthouses and the like, but are also prefixes. */
const UNSURE = ['B', 'R', 'J', 'T', 'LH'];
export const isPortable = (call: string) => call.includes('/');

export function entityLookup(cty: Cty, table: DxccTable) {
  const known = new Map<string, Country | null>();
  const answer = (e: Entity | undefined, how: Country['how']): Country | null => (e && table[e.prefix] ? { ...table[e.prefix], how } : null);
  const longest = (s: string): Entity | undefined => { for (let n = s.length; n > 0; n--) { const e = cty.prefixes.get(s.slice(0, n)); if (e) return e; } };
  const byPrefix = (s: string): Country | null => {
    const r = answer(longest(s), 'prefix');
    // KG4 is Guantanamo Bay only with two letters after it, or as a prefix alone.
    return r?.dxcc === 105 && s.startsWith('KG4') && s.length !== 5 && s.length !== 3 ? answer(cty.prefixes.get('K'), 'prefix') : r;
  };
  const whole = (s: string) => answer(cty.exact.get(s), 'exact') ?? (looksLikeCall(s) ? byPrefix(s) : null);

  function find(call: string): Country | null {
    const all = call.split('/');
    if (all.some((s) => !/^[A-Z0-9]+$/.test(s)) || all.slice(1).some((s) => s === 'MM' || s === 'AM')) return null;
    if (cty.exact.has(call)) return answer(cty.exact.get(call), 'exact');
    const parts = all.filter((s, i) => i === 0 || !PLAIN.test(s));
    if (parts.length > 2) return null;
    if (parts.length === 1) {
      const digit = all.slice(1).find((s) => /^\d$/.test(s));
      const home = whole(parts[0]);
      if (!digit || !home) return home;
      // Another call area can be another country, as in Russia or Spain.
      const moved = byPrefix(parts[0].replace(/^([A-Z0-9]{1,2}?)\d(?=[A-Z0-9]*[A-Z]$)/, (_, p) => p + digit));
      return moved?.dxcc === home.dxcc ? home : null;
    }
    const [a, b] = parts;
    if (UNSURE.includes(b)) return null;
    const full = [a, b].map(looksLikeCall);
    if (!full[0] && !full[1]) return null;
    if (full[0] !== full[1]) {
      // W1AW/9IN is an event name, not a visit to Zambia: only a listed prefix, or one with a digit after it, counts.
      const p = full[0] ? b : a;
      return cty.prefixes.has(p) || cty.prefixes.has(p.replace(/\d$/, '')) ? byPrefix(p) : null;
    }
    // Both could be a whole call. VP2E/N0CALL is clear, because VP2E is a prefix in the list.
    const listed = [a, b].map((s) => cty.prefixes.has(s));
    return listed[0] === listed[1] ? null : byPrefix(listed[0] ? a : b);
  }
  return (call: string): Country | null => {
    const c = String(call ?? '').trim().toUpperCase();
    if (!c || c.length > 20) return null;
    let r = known.get(c);
    if (r === undefined) {
      if (known.size > 50000) known.clear();
      known.set(c, r = find(c));
    }
    return r;
  };
}
