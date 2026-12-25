// The station and every settings section, kept in one local file that git ignores.
import { copyFile, constants, readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { SECTIONS } from '../shared/features/index.ts';
import { parseSection, type Values } from '../shared/sections.ts';
import type { Antenna, Radio, Station, StationBasics as Basics } from '../shared/types.ts';
import { atomicWrite, parsePrivate } from './cache.ts';

const LOCAL = path.resolve(process.env.HRI_CONFIG ?? 'config/station.local.json');
const EXAMPLE = path.resolve('config/station.example.json');
let current: Station;
let configured = false;
/** The file as read, so that keys this version does not know survive a save. */
let onDisk: Record<string, any> | null = null;
let broken = false;
let fileWarning = '';
const sectionWarnings = new Map<string, string[]>();

export const station = () => current;
export const isConfigured = () => configured;
/** Problems to show on the page. */
export const configWarnings = () => [...(fileWarning ? [fileWarning] : []), ...[...sectionWarnings.values()].flat()];
/** Location as sent to outside services: 0.1 degree, roughly 10 km. */
export const publicLocation = () => ({ lat: Math.round(current.lat * 10) / 10, lon: Math.round(current.lon * 10) / 10 });
/** Current values of a settings section. Always complete and inside their limits. */
export const section = <T = Values>(id: string): T => {
  const v = current.settings[id];
  if (!v) throw new Error('No settings section ' + id);
  return v as T;
};

/**
 * Emits 'change' with a Set of what changed: callsign, location, radios, antennas, notify, rigctld, wsjtx,
 * meshcore, section:<id> and also section:<id>.<field>, or configured when the station was entered for the
 * first time.
 */
export const changes = new EventEmitter();
changes.setMaxListeners(50);

const CALL = /^[A-Z0-9]{1,3}[0-9][A-Z0-9]{0,4}[A-Z](\/[A-Z0-9]{1,4})?$/;
export const validCall = (s: string) => CALL.test(s);

export function parseStation(raw: any): Basics {
  const fail = (m: string): never => { throw new Error(m); };
  const num = (v: unknown, name: string, lo: number, hi: number): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : fail(name + ' must be a number from ' + lo + ' to ' + hi);
  const opt = (v: unknown, name: string, lo: number, hi: number) => (v === undefined || v === null ? undefined : num(v, name, lo, hi));
  const str = (v: unknown, name: string, max = 80): string => (typeof v === 'string' && v.length <= max ? v.trim() : fail(name + ' must be text'));
  if (!raw || typeof raw !== 'object') fail('Station settings are missing');
  const callsign = str(raw.callsign, 'Callsign', 15).toUpperCase();
  if (!validCall(callsign)) fail('Callsign does not look valid');
  const list = (v: unknown): any[] => (Array.isArray(v) && v.length <= 30 ? v : []);
  const radios: Radio[] = list(raw.radios).map((r, i) => ({
    id: str(r.id ?? 'r' + i, 'Radio id'), name: str(r.name, 'Radio name'), bands: str(r.bands ?? '', 'Radio bands'),
    powerW: num(r.powerW, 'Radio power', 0.001, 2000), control: r.control ? str(r.control, 'Radio control') : undefined,
  }));
  const antennas: Antenna[] = list(raw.antennas).map((a, i) => ({
    id: str(a.id ?? 'a' + i, 'Antenna id'), name: str(a.name, 'Antenna name'),
    type: ['wire', 'vertical', 'collinear', 'yagi'].includes(a.type) ? a.type : fail('Unknown antenna type'),
    use: a.use === 'vhf' ? 'vhf' : 'hf',
    heightM: num(a.heightM, 'Antenna height', 0, 200), endHeightM: opt(a.endHeightM, 'Antenna end height', 0, 200),
    azimuthDeg: opt(a.azimuthDeg, 'Antenna azimuth', 0, 360), gainDbi: num(a.gainDbi, 'Antenna gain', -30, 30),
    gainDbi70cm: opt(a.gainDbi70cm, 'Antenna 70 cm gain', -30, 30), groundSlopeDeg: opt(a.groundSlopeDeg, 'Ground slope', 0, 45),
    lossDb: opt(a.lossDb, 'Antenna loss', 0, 40),
  }));
  const it = raw.integrations ?? {};
  const port = (v: unknown, d: number) => (v === undefined ? d : num(v, 'Port', 1, 65535));
  return {
    callsign, radios, antennas,
    lat: num(raw.lat, 'Latitude', -89.9, 89.9), lon: num(raw.lon, 'Longitude', -180, 180),
    place: raw.place ? str(raw.place, 'Place') : undefined,
    notify: {
      satellites: list(raw.notify?.satellites).map((s) => str(s, 'Satellite')),
      minElevation: num(raw.notify?.minElevation ?? 15, 'Minimum elevation', 0, 90),
      leadMinutes: num(raw.notify?.leadMinutes ?? 10, 'Lead time', 0, 120),
    },
    integrations: {
      rigctld: { enabled: !!it.rigctld?.enabled, host: str(it.rigctld?.host ?? '127.0.0.1', 'Rig host'), port: port(it.rigctld?.port, 4532), allowTune: !!it.rigctld?.allowTune },
      wsjtx: { enabled: !!it.wsjtx?.enabled, port: port(it.wsjtx?.port, 2237), multicast: it.wsjtx?.multicast ? str(it.wsjtx.multicast, 'Multicast group') : undefined, otherComputers: !!it.wsjtx?.otherComputers },
      meshcore: {
        enabled: !!it.meshcore?.enabled, transport: it.meshcore?.transport === 'tcp' ? 'tcp' : 'serial',
        path: it.meshcore?.path ? str(it.meshcore.path, 'Serial port') : undefined,
        host: it.meshcore?.host ? str(it.meshcore.host, 'Mesh host') : undefined, port: port(it.meshcore?.port, 5000),
      },
    },
  };
}

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

function readSections(raw: unknown): Station['settings'] {
  sectionWarnings.clear();
  const from = isObject(raw) ? raw : {};
  if (raw !== undefined && !isObject(raw)) sectionWarnings.set('', ['The saved settings for alerts and features are not readable. The defaults are used.']);
  return Object.fromEntries(SECTIONS.map((s) => {
    const { values, warnings } = parseSection(s, Object.hasOwn(from, s.id) ? from[s.id] : undefined, 'lenient');
    if (warnings.length) sectionWarnings.set(s.id, [...warnings.map((w) => w + '. The default is used.'), ...(s.fields.some((f) => f.connects) ? [s.title + ': its connections are off until you save it again.'] : [])]);
    return [s.id, values];
  }));
}

export async function loadConfig() {
  onDisk = null;
  configured = broken = false;
  fileWarning = '';
  let raw: any;
  try {
    raw = parsePrivate(await readFile(LOCAL, 'utf8'));
    if (!isObject(raw)) throw new Error('it holds no settings');
    // Sections can be saved before the station itself is entered.
    const early = raw.callsign === undefined && raw.lat === undefined && raw.lon === undefined && isObject(raw.settings);
    if (!early) {
      current = { ...parseStation(raw), settings: {} };
      configured = true;
    }
    onDisk = raw;
  } catch (e: any) {
    if (e?.code !== 'ENOENT') {
      broken = true;
      fileWarning = 'Your settings file could not be used: ' + e.message + '. The example station is shown. Your file is kept as a copy when you save.';
      console.error('Could not use ' + LOCAL + ': ' + e.message);
    }
  }
  if (!configured) current = { ...parseStation(JSON.parse(await readFile(EXAMPLE, 'utf8'))), settings: {} };
  current.settings = readSections(onDisk?.settings);
}

/** Copies a file the first time. false when there is nothing to copy. */
async function keepCopy(to: string): Promise<boolean> {
  try { await copyFile(LOCAL, to, constants.COPYFILE_EXCL); return true; } catch (e: any) {
    if (e.code === 'EEXIST') return true;
    if (e.code === 'ENOENT') return false;
    throw new Error('The old settings file could not be copied, so nothing was saved: ' + e.message);
  }
}
async function store(basics: Basics | null, settings: Record<string, any>) {
  let note = '';
  if (broken) {
    const copy = LOCAL + '.broken-' + new Date().toISOString().replace(/[:.]/g, '-');
    if (await keepCopy(copy)) note = 'Your old settings file could not be read. It is kept as ' + path.basename(copy) + '.';
  } else if (onDisk && !Object.hasOwn(onDisk, 'settings')) await keepCopy(LOCAL + '.before-0.2');
  const old = onDisk ?? {};
  const next: Record<string, any> = { ...old, ...basics, settings };
  if (basics) for (const k of ['notify', 'integrations'] as const) next[k] = { ...(isObject(old[k]) ? old[k] : {}), ...basics[k] };
  await atomicWrite(LOCAL, JSON.stringify(next, null, 2) + '\n');
  onDisk = JSON.parse(JSON.stringify(next));
  broken = false;
  if (note || !fileWarning.startsWith('Your old')) fileWarning = note;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function replaceCurrent(next: Station, first = false) {
  const old = current;
  const keys = new Set<string>(first ? ['configured'] : []);
  if (old.callsign !== next.callsign) keys.add('callsign');
  if (old.lat !== next.lat || old.lon !== next.lon) keys.add('location');
  for (const k of ['radios', 'antennas', 'notify'] as const) if (!same(old[k], next[k])) keys.add(k);
  for (const k of ['rigctld', 'wsjtx', 'meshcore'] as const) if (!same(old.integrations[k], next.integrations[k])) keys.add(k);
  for (const s of SECTIONS) for (const f of s.fields) if (!same(old.settings[s.id][f.key], next.settings[s.id][f.key])) keys.add('section:' + s.id).add('section:' + s.id + '.' + f.key);
  current = next;
  if (keys.size) changes.emit('change', keys);
}

// Two pages can save at once, so saves run one at a time.
let queue: Promise<unknown> = Promise.resolve();
const inTurn = <T,>(job: () => Promise<T>): Promise<T> => { const p = queue.then(job); queue = p.catch(() => {}); return p; };

/**
 * Save the station. A missing key keeps its saved value, also one level down in notify and integrations, so
 * a page from an older version cannot erase what it does not know. Sections are saved with saveSection.
 */
export const saveConfig = (raw: unknown): Promise<Station> => inTurn(async () => {
  if (!isObject(raw)) throw new Error('Station settings are missing');
  if (!configured && raw.callsign === undefined) throw new Error('Enter your callsign and location under Setup first');
  const { settings, ...body } = raw;
  const { settings: kept, ...was } = current;
  const merged: Record<string, any> = { ...was, ...body };
  for (const k of ['notify', 'integrations'] as const) merged[k] = { ...was[k], ...(isObject(body[k]) ? body[k] : {}) };
  // Loading ignores a list that is too long; saving one would silently erase it.
  for (const [name, v] of [['radios', merged.radios], ['antennas', merged.antennas], ['satellites', merged.notify.satellites]] as const) if (Array.isArray(v) && v.length > 30) throw new Error('At most 30 ' + name + ' can be saved');
  const next = parseStation(merged);
  await store(next, isObject(onDisk?.settings) ? onDisk.settings : {});
  const first = !configured;
  configured = true;
  replaceCurrent({ ...next, settings: kept }, first);
  return current;
});

/** Save some fields of one section. Resolves null if there is no such section. */
export const saveSection = (id: string, patch: unknown): Promise<Values | null> => inTurn(async () => {
  const s = SECTIONS.find((x) => x.id === id);
  if (!s) return null;
  if (!isObject(patch)) throw new Error('Send the changed settings');
  for (const k of Object.keys(patch)) if (!s.fields.some((f) => f.key === k)) throw new Error(s.title + ' has no setting called ' + k);
  const { values } = parseSection(s, { ...current.settings[id], ...patch }, 'strict');
  const all = isObject(onDisk?.settings) ? onDisk.settings : {};
  const { settings, ...basics } = current;
  // Before the station is entered, only the sections are saved, so the example never counts as yours.
  await store(configured ? basics : null, { ...all, [id]: { ...(isObject(all[id]) ? all[id] : {}), ...values } });
  sectionWarnings.delete(id);
  replaceCurrent({ ...basics, settings: { ...settings, [id]: values } });
  return values;
});
