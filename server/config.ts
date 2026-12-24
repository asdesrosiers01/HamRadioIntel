import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Antenna, Radio, Station } from '../shared/types.ts';

const LOCAL = path.resolve(process.env.HRI_CONFIG ?? 'config/station.local.json');
const EXAMPLE = path.resolve('config/station.example.json');
let current: Station;
let configured = false;

export const station = () => current;
export const isConfigured = () => configured;
/** Location as sent to outside services: 0.1 degree, roughly 10 km. */
export const publicLocation = () => ({ lat: Math.round(current.lat * 10) / 10, lon: Math.round(current.lon * 10) / 10 });

const CALL = /^[A-Z0-9]{1,3}[0-9][A-Z0-9]{0,4}[A-Z](\/[A-Z0-9]{1,4})?$/;
export const validCall = (s: string) => CALL.test(s);

export function parseStation(raw: any): Station {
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
      wsjtx: { enabled: !!it.wsjtx?.enabled, port: port(it.wsjtx?.port, 2237), multicast: it.wsjtx?.multicast ? str(it.wsjtx.multicast, 'Multicast group') : undefined },
      meshcore: {
        enabled: !!it.meshcore?.enabled, transport: it.meshcore?.transport === 'tcp' ? 'tcp' : 'serial',
        path: it.meshcore?.path ? str(it.meshcore.path, 'Serial port') : undefined,
        host: it.meshcore?.host ? str(it.meshcore.host, 'Mesh host') : undefined, port: port(it.meshcore?.port, 5000),
      },
    },
  };
}

export async function loadConfig() {
  try {
    current = parseStation(JSON.parse(await readFile(LOCAL, 'utf8')));
    configured = true;
  } catch (e: any) {
    if (e?.code !== 'ENOENT') console.error('Ignoring ' + LOCAL + ': ' + e.message);
    current = parseStation(JSON.parse(await readFile(EXAMPLE, 'utf8')));
  }
}

export async function saveConfig(raw: unknown): Promise<Station> {
  const next = parseStation(raw);
  await mkdir(path.dirname(LOCAL), { recursive: true });
  await writeFile(LOCAL + '.tmp', JSON.stringify(next, null, 2) + '\n');
  await rename(LOCAL + '.tmp', LOCAL);
  current = next;
  configured = true;
  return next;
}
