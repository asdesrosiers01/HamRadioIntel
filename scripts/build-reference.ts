// Makes the files in reference/ for Needed DX. Run it by hand, a few times a year at most:
//   node scripts/build-reference.ts <folder>
// Sources that are not yet in the folder are downloaded into it, once each. The program itself never downloads them.
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseCty, plainName } from '../shared/cty.ts';

const SOURCES = {
  'cty.dat': 'https://raw.githubusercontent.com/WSJTX/wsjtx/master/cty.dat',
  'lic.txt': 'https://raw.githubusercontent.com/WSJTX/wsjtx/master/cty.dat_copyright.txt',
  'adif.htm': 'https://www.adif.org/318/ADIF_318.htm',
  // Only to compare with. Not kept.
  'codes.csv': 'https://raw.githubusercontent.com/jj1bdx/ctydat-entitycode/main/prefix_to_entitycode.csv',
  'ne.geojson': 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_1_states_provinces.geojson',
};
const from = process.argv[2];
if (!from) { console.error('Name a folder for the downloads.'); process.exit(1); }
const out = path.resolve(import.meta.dirname, '../reference');
await mkdir(from, { recursive: true });
await mkdir(out, { recursive: true });
for (const [name, url] of Object.entries(SOURCES)) {
  const f = path.join(from, name);
  if (await access(f).then(() => true, () => false)) continue;
  const r = await fetch(url, { headers: { 'User-Agent': 'HamRadioIntel build script' } });
  if (!r.ok) throw new Error(url + ': HTTP ' + r.status);
  await writeFile(f, Buffer.from(await r.arrayBuffer()));
}
const read = (n: string) => readFile(path.join(from, n), 'utf8');

// --- Countries: match the names in cty.dat with those in the ADIF list ------------------------------
await copyFile(path.join(from, 'cty.dat'), path.join(out, 'cty.dat'));
await copyFile(path.join(from, 'lic.txt'), path.join(out, 'cty.LICENSE.txt'));
const cty = parseCty(await read('cty.dat'));
const html = await read('adif.htm');
const start = html.indexOf('id="DXCC_Entity_Code_Enumeration"');
const rows = [...html.slice(start, html.indexOf('</table>', start)).matchAll(/<td>(\d+)<\/td>\s*<td>([^<]*)<\/td>\s*<td>([^<]*)<\/td>/g)]
  .filter((m) => m[3].trim() !== 'Y').map((m) => ({ dxcc: Number(m[1]), name: m[2].replaceAll('&amp;', '&') }));
const byName = new Map(rows.map((r) => [plainName(r.name), r.dxcc]));
/** Primary prefix to the name in the ADIF list, where the two lists word it differently. */
const WORDED: Record<string, string> = {
  '1A': 'Sovereign Military Order of Malta', '3B9': 'Rodrigues', '3W': 'Viet Nam', '9Q': 'Democratic Republic of the Congo', HV: 'Vatican', K: 'United States of America',
  KP2: 'Virgin Is.', P5: "Democratic People's Rep. of Korea", PY0S: 'St. Peter & St. Paul Rocks', T30: 'W. Kiribati (Gilbert Is.)', T31: 'C. Kiribati (British Phoenix Is.)',
  T32: 'E. Kiribati (Line Is.)', T33: 'Banaba I. (Ocean I.)', TA: 'Turkey', TL: 'Central Africa', Z3: 'North Macedonia (Republic of)', Z8: 'South Sudan (Republic of)',
  ZC4: 'UK Sovereign Base Areas on Cyprus', ZL9: 'New Zealand Subantarctic Islands', ZS: 'Republic of South Africa', ZS8: 'Prince Edward & Marion Is.',
};
const table: Record<string, { dxcc: number; name: string }> = {};
for (const e of cty.entities) {
  const dxcc = byName.get(plainName(WORDED[e.prefix] ?? e.name));
  if (!dxcc) throw new Error('No ADIF number for ' + e.prefix + ' ' + e.name);
  table[e.prefix] = { dxcc, name: e.name };
}
const used = new Set(Object.values(table).map((x) => x.dxcc));
if (used.size !== cty.entities.length) throw new Error('Two countries got the same number');
for (const r of rows) if (!used.has(r.dxcc)) console.log('Not in cty.dat: ' + r.dxcc + ' ' + r.name);
let differ = 0;
for (const line of (await read('codes.csv')).trim().split(/\r?\n/)) {
  const [prefix, code] = line.split(',');
  if (table[prefix]?.dxcc !== Number(code)) { differ++; console.log('Differs from the comparison list: ' + line + ', here ' + table[prefix]?.dxcc); }
}
await writeFile(path.join(out, 'dxcc.json'), '{\n' + Object.entries(table).map(([k, v]) => JSON.stringify(k) + ':' + JSON.stringify(v)).join(',\n') + '\n}\n');
console.log(cty.entities.length + ' countries, ' + differ + ' differences, cty.dat of ' + cty.date);

// --- States -----------------------------------------------------------------------------------------
type Ring = [number, number][];
const states: Record<string, Ring[]> = {};
const round = (r: number[][]): Ring => r.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
for (const f of JSON.parse(await read('ne.geojson')).features) {
  if (f.properties.iso_a2 !== 'US') continue;
  // The District of Columbia counts as Maryland.
  const id = f.properties.postal === 'DC' ? 'MD' : f.properties.postal;
  (states[id] ??= []).push(...(f.geometry.type === 'Polygon' ? f.geometry.coordinates : f.geometry.coordinates.flat()).map(round));
}
const ids = Object.keys(states).sort();
if (ids.length !== 50) throw new Error('Expected 50 states, found ' + ids.length);
await writeFile(path.join(out, 'us-states.json'), '{\n' + ids.map((s) => JSON.stringify(s) + ':' + JSON.stringify(states[s])).join(',\n') + '\n}\n');

// A grid counts as touching a state when they overlap, or come within 0.05 degree: the shapes are simplified.
const EDGE = 0.05;
const inside = (x: number, y: number, rings: Ring[]) => {
  let odd = false;
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][1] > y !== r[j][1] > y && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) odd = !odd;
  return odd;
};
/** Does the line from a to b pass through the box? */
function crosses(a: number[], b: number[], w: number, s: number, e: number, n: number): boolean {
  let [t0, t1] = [0, 1];
  for (const [d, lo, hi] of [[b[0] - a[0], w - a[0], e - a[0]], [b[1] - a[1], s - a[1], n - a[1]]]) {
    if (d === 0) { if (lo > 0 || hi < 0) return false; continue; }
    t0 = Math.max(t0, Math.min(lo / d, hi / d));
    t1 = Math.min(t1, Math.max(lo / d, hi / d));
  }
  return t0 <= t1;
}
const grids: Record<string, string[]> = {};
for (let gx = 0; gx < 180; gx++) for (let gy = 100; gy < 170; gy++) {
  const [w, s, e, n] = [gx * 2 - 180 - EDGE, gy - 90 - EDGE, gx * 2 - 178 + EDGE, gy - 89 + EDGE];
  if (w > -60 && e < 170) continue;
  // Either an edge of the state passes through the box, or the box lies wholly inside or outside of it.
  const hit = ids.filter((id) => [0, 360, -360].some((o) => inside((w + e) / 2 + o, (s + n) / 2, states[id]) || states[id].some((r) => r.some((p, i) => i > 0 && crosses(r[i - 1], p, w + o, s, e + o, n)))));
  if (hit.length) grids[String.fromCharCode(65 + Math.floor(gx / 10), 65 + Math.floor(gy / 10)) + (gx % 10) + (gy % 10)] = hit;
}
await writeFile(path.join(out, 'grid-states.json'), '{\n' + Object.keys(grids).sort().map((g) => JSON.stringify(g) + ':' + JSON.stringify(grids[g])).join(',\n') + '\n}\n');
console.log(Object.keys(grids).length + ' grids, ' + Object.values(grids).filter((x) => x.length === 1).length + ' in one state only');
