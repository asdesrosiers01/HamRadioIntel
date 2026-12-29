// Planning a park activation: the park list, times, and the card and CSV to take along.
import { distanceKm, nextSunEvent, type LatLon } from './geo.ts';
import { WORDS, type Word } from './reach.ts';

const HOUR = 3600000;
const DAY = 24 * HOUR;
export type Park = LatLon & { ref: string; name: string; where: string };
export type ParkRow = Park & { km: number | null; bearing: number | null };
export type ParksReply = { at: number | null; listed: number; matches: number; parks: ParkRow[] };
export const PLAN_MODES = ['SSB', 'CW', 'FT8'] as const;
export type PlanMode = (typeof PLAN_MODES)[number];
export type BandReach = { id: string; near: number; mid: number; far: number; score: number };
export type PlanHour = { t: number; best: string | null; climatology: boolean; bands: BandReach[] };
export type Shift = { name: string; start: number; end: number; approximate: boolean };
export type SunEvent = { type: 'sunrise' | 'sunset'; time: number; inVisit: boolean };
export type Plan = {
  park: Park | null; position: LatLon & { grid: string }; pinKm: number | null; start: number; end: number;
  utcSplit: { before: number; after: number } | null; shifts: Shift[]; sun: SunEvent[]; hours: PlanHour[];
  basisOk: boolean; soundings: number; mode: PlanMode; watts: number; antenna: string;
};
/** Where a repeater can be used from the park. km and bearing are from the park, never from home. */
export type Outlook = { call: string; mhz: number; offset: number; mode: string; tone: string; city: string; km: number; bearing: number; result: Word; note: string };
export type OutlookReply = { repeaters: Outlook[]; matches: number; missingTerrain: boolean; listAt: number; stale: boolean };

/** Quoted CSV: doubled quotes, and commas and line breaks inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endRow = () => { if (row.length > 1 || row[0]) rows.push(row); row = []; };
  while (i < text.length) {
    let cell = '';
    if (text[i] === '"') {
      for (i++; i < text.length; i++) {
        const q = text.indexOf('"', i);
        if (q < 0) throw new Error('A quote in the file is never closed');
        cell += text.slice(i, q);
        i = q + 1;
        if (text[i] !== '"') break;
        cell += '"';
      }
    }
    const from = i;
    while (i < text.length && text[i] !== ',' && text[i] !== '\n' && text[i] !== '\r') i++;
    row.push(cell + text.slice(from, i));
    if (text[i] === ',') { i++; if (i >= text.length) row.push(''); continue; }
    if (text[i] === '\r') i++;
    if (text[i] === '\n') i++;
    endRow();
  }
  endRow();
  return rows;
}
const NEEDED = ['reference', 'name', 'active', 'latitude', 'longitude'];
const tidy = (v: string | undefined, max: number) => (v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
/** The usable parks of the list that Parks on the Air publishes. Throws if the text is not that list. */
export function parseParks(csv: string): { parks: Park[]; skipped: number } {
  const wrong = 'This is not the park list from pota.app';
  let rows: string[][];
  try { rows = parseCsv(csv); } catch { throw new Error(wrong + ', or it is cut short'); }
  const head = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  if (!NEEDED.every((n) => head.includes(n))) throw new Error(wrong);
  const [ref, name, active, lat, lon, where] = [...NEEDED, 'locationdesc'].map((n) => head.indexOf(n));
  const parks: Park[] = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const id = tidy(r[ref], 99);
    const [a, b] = [r[lat], r[lon]].map((x) => (x?.trim() ? Number(x) : NaN));
    if (r[active]?.trim() !== '1' || !id || id.length > 15 || !(Math.abs(a) <= 90) || !(Math.abs(b) <= 180) || (a === 0 && b === 0)) { skipped++; continue; }
    parks.push({ ref: id.toUpperCase(), name: tidy(r[name], 120), where: tidy(r[where], 200), lat: a, lon: b });
  }
  if (!parks.length) throw new Error('The file has no active park with a position');
  return { parks, skipped };
}

/** An exact reference first, then references that begin so, then names with every word. Nearest first within each. */
export function searchParks<P extends Park>(parks: readonly P[], q: string, home: LatLon | null): P[] {
  const text = q.trim().toLowerCase();
  const words = text.split(/\s+/);
  const found: { p: P; rank: number; km: number }[] = [];
  for (const p of parks) {
    const ref = p.ref.toLowerCase();
    const name = p.name.toLowerCase();
    const rank = ref === text ? 0 : ref.startsWith(text) ? 1 : words.every((w) => name.includes(w)) ? 2 : 3;
    if (rank < 3) found.push({ p, rank, km: home ? distanceKm(home, p) : 0 });
  }
  return found.sort((a, b) => a.rank - b.rank || a.km - b.km || (a.p.ref < b.p.ref ? -1 : 1)).map((x) => x.p);
}

export const nextHour = (t: number) => Math.ceil(t / HOUR) * HOUR;
/** Set when 00:00 UTC falls inside the visit: minutes before and after it. */
export function utcSplit(start: number, end: number): { before: number; after: number } | null {
  const midnight = (Math.floor(start / DAY) + 1) * DAY;
  return midnight < end ? { before: Math.round((midnight - start) / 60000), after: Math.round((end - midnight) / 60000) } : null;
}
const hourOf = (x: number) => ((Math.round(x) % 24) + 24) % 24;
/** Start of the Late and Early Shift in UTC hours, by the longitude of the park. */
export const shiftHours = (lon: number) => ({ late: hourOf(18 - lon / 15), early: hourOf(2 - lon / 15) });
export function shiftsIn(lon: number, start: number, end: number, approximate: boolean): Shift[] {
  const { late, early } = shiftHours(lon);
  const day = Math.floor(start / DAY) * DAY;
  return [-1, 0, 1].flatMap((d) => ([['Late Shift', late, 8], ['Early Shift', early, 6]] as const).map(([name, h, len]) => ({ name, start: day + d * DAY + h * HOUR, end: day + d * DAY + (h + len) * HOUR, approximate })))
    .filter((s) => s.start < end && s.end > start).sort((a, b) => a.start - b.start);
}
/** Every sunrise and sunset in the visit, or the next one if there is none. */
export function sunIn(p: LatLon, start: number, end: number): SunEvent[] {
  const out: SunEvent[] = [];
  for (let e = nextSunEvent(p, start); e; e = nextSunEvent(p, e.time)) {
    if (e.time >= end) { if (!out.length) out.push({ ...e, inVisit: false }); break; }
    out.push({ ...e, inVisit: true });
  }
  return out;
}

const two = (n: number) => String(n).padStart(2, '0');
export const utcTime = (t: number) => new Date(t).toISOString().slice(11, 16);
export const utcDate = (t: number) => new Date(t).toISOString().slice(0, 10);
/** One line for each run of hours with the same best band. */
export function planLines(hours: readonly PlanHour[]): string[] {
  const runs: { from: number; to: number; text: string }[] = [];
  for (const h of hours) {
    const near = h.bands.filter((b) => b.id !== h.best && b.id !== '60m').reduce<BandReach | null>((a, b) => (!a || b.near > a.near ? b : a), null);
    const best = h.bands.find((b) => b.id === h.best);
    const text = !best ? 'no band looks reliable' : best.id + (near && near.near >= 3 && near.near > best.near ? ', then ' + near.id + ' for nearby stations' : '');
    const last = runs.at(-1);
    if (last?.text === text) last.to = h.t + HOUR; else runs.push({ from: h.t, to: h.t + HOUR, text });
  }
  return runs.map((r) => utcTime(r.from) + ' to ' + utcTime(r.to) + ' UTC: ' + r.text + '.');
}

export const RULES = 'A valid activation needs 10 contacts from the park within one UTC day.';
export const PIN = 'The pin is not the boundary. Check that you are inside the park and on public land.';
export const REPEATER_RULE = 'Contacts through repeaters do not count for POTA unless the repeater is on a satellite. Use them for help and to arrange direct contacts. Listings can be out of date; do not rely on one in an emergency.';
export const splitText = (s: { before: number; after: number }) => '00:00 UTC falls in your visit. You need 10 contacts on one side of it: ' + s.before + ' minutes before, ' + s.after + ' after.';
export const shiftText = (s: Shift) => s.name + ' ' + utcTime(s.start) + ' to ' + utcTime(s.end) + ' UTC' + (s.approximate ? ' (approximate: POTA uses the state or province pin)' : '');
export const sunText = (s: SunEvent) => (s.type === 'sunrise' ? 'Sunrise ' : 'Sunset ') + utcTime(s.time) + ' UTC' + (s.inVisit ? '' : ', after your visit');
const splitSign = (offset: number) => (offset > 0 ? '+' : offset < 0 ? '-' : '');
/** A digital access code such as CC1 is not a tone. */
export const toneText = (tone: string) => (!tone ? 'tone not listed' : /^\d/.test(tone) ? 'tone ' + tone : tone);
const toneHz = (tone: string) => (/^[0-9]+([.][0-9]+)?$/.test(tone.trim()) ? Number(tone).toFixed(1) : '');

/** Breaks text at 80 columns. A word that is longer is cut. */
export function wrap(text: string, width = 80, indent = ''): string[] {
  const out: string[] = [];
  let line = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    const room = () => width - (out.length ? indent.length : 0);
    if (line && line.length + 1 + word.length > room()) { out.push((out.length ? indent : '') + line); line = ''; }
    while (word.length > room()) { out.push((out.length ? indent : '') + word.slice(0, room())); word = word.slice(room()); }
    line = line ? line + ' ' + word : word;
  }
  if (line) out.push((out.length ? indent : '') + line);
  return out;
}
/** Plain text to print or keep on a phone. It must never hold the home position, or a distance or bearing from it. */
export function cardText(p: Plan, repeaters: readonly Outlook[] | null, local: (t: number) => string, now: number): string {
  const pos = p.position;
  const out: string[] = ['PARK ACTIVATION PLAN', ''];
  const add = (text: string, indent = '  ') => { out.push(...wrap(text, 80, indent)); };
  add(p.park ? p.park.ref + ' ' + p.park.name + (p.park.where ? ', ' + p.park.where : '') : 'Position without a chosen park');
  add('Position ' + pos.lat.toFixed(4) + ', ' + pos.lon.toFixed(4) + '  ' + pos.grid);
  add('Visit ' + utcDate(p.start) + ' ' + utcTime(p.start) + ' to ' + utcDate(p.end) + ' ' + utcTime(p.end) + ' UTC');
  add('Local ' + local(p.start) + ' to ' + local(p.end));
  out.push('');
  if (p.utcSplit) add('WARNING: ' + splitText(p.utcSplit));
  add(RULES);
  add(PIN);
  for (const s of p.shifts) add(shiftText(s));
  for (const s of p.sun) add(sunText(s));
  out.push('', 'BANDS, ' + p.mode + ', ' + p.watts + ' W. Chance in %, near / mid / far');
  for (const l of planLines(p.hours)) add(l);
  for (const h of p.hours) {
    const top = [...h.bands].sort((a, b) => b.score - a.score).slice(0, 4);
    add(utcTime(h.t) + '  ' + top.map((b) => b.id + ' ' + [b.near, b.mid, b.far].join('/')).join('  ') + (h.climatology ? '  (typical day)' : ''), '       ');
  }
  add('The chance that one station picked at random copies you. Near is 150 to 300 km, mid 600 to 1000 km, far 1500 to 2500 km.');
  if (!p.basisOk) add('These are a guess: there was no recent solar data.');
  out.push('');
  if (repeaters) {
    out.push('REPEATERS, distance from the park');
    if (!repeaters.length) out.push('None listed nearby.');
    for (const r of repeaters) add([r.call, r.mhz.toFixed(4), splitSign(r.offset) + Math.abs(r.offset).toFixed(3), toneText(r.tone), r.mode, r.city, Math.round(r.km) + ' km', WORDS[r.result].toLowerCase()].filter(Boolean).join('  '), '    ');
    add(REPEATER_RULE);
  } else add('Repeaters were not checked.');
  out.push('');
  add('Estimates only. Bands are not checked against your licence. Made ' + utcDate(now) + ' ' + utcTime(now) + ' UTC.');
  return out.join('\n') + '\n';
}

/** A spreadsheet would run a cell that begins with one of these. */
const cell = (v: unknown) => { const s = String(v); return '"' + (/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"'; };
export const isFm = (mode: string) => /^(fm|nfm|)$/i.test(mode.trim());
/** FM repeaters in the generic CSV form of CHIRP. */
export function chirpCsv(repeaters: readonly Outlook[]): string {
  const head = 'Location,Name,Frequency,Duplex,Offset,Tone,rToneFreq,cToneFreq,DtcsCode,DtcsPolarity,Mode,TStep,Skip,Comment';
  const body = repeaters.filter((r) => isFm(r.mode)).map((r, i) => {
    const tone = toneHz(r.tone);
    const note = [tone ? '' : 'Check tone: ' + (r.tone || 'not listed'), r.city, Math.round(r.km) + ' km from the park', WORDS[r.result]].filter(Boolean).join(', ');
    return [i, r.call, r.mhz.toFixed(6), splitSign(r.offset), Math.abs(r.offset).toFixed(6), tone ? 'Tone' : '', tone || '88.5', '88.5', '023', 'NN', 'FM', '5.00', '', note].map((v, j) => (j === 3 ? v : cell(v))).join(',');
  });
  return [head, ...body].join('\n') + '\n';
}

export type Chosen = { park: Park | null; spot: string; start: number; hours: number };
/** What the page kept from last time. Anything damaged is left out, and a start in the past becomes the next full hour. */
export function restore(text: string | null, now: number): Chosen {
  let k: any = null;
  try { k = JSON.parse(text ?? 'null'); } catch { /* damaged */ }
  const p = k?.park;
  const ok = p && typeof p.ref === 'string' && typeof p.name === 'string' && typeof p.where === 'string' && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
  return {
    park: ok ? { ref: p.ref, name: p.name, where: p.where, lat: p.lat, lon: p.lon } : null,
    spot: typeof k?.spot === 'string' ? k.spot.slice(0, 60) : '',
    start: Number.isFinite(k?.start) && k.start >= now - HOUR && k.start <= now + 7 * DAY ? k.start : nextHour(now),
    hours: Number.isInteger(k?.hours) && k.hours >= 1 && k.hours <= 12 ? k.hours : 3,
  };
}
/** The value for a date and time input, read as UTC. */
export const utcInput = (t: number) => { const d = new Date(t); return d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()) + 'T' + two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()); };
