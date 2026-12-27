// The login password: which ones are good enough, how one is hashed, and the file that keeps the hash.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, atomicWrite } from '../../cache.ts';

export const PASSWORD_FILE = path.join(DATA_DIR, 'access.json');
export const FAILURES_FILE = path.join(DATA_DIR, 'access-failures.json');

const COST = { N: 131072, r: 8, p: 1 };
const KEY_BYTES = 32;
const SALT_BYTES = 16;
/** 128 MiB is needed, and Node refuses a limit of exactly that. */
const MAX_MEMORY = 192 * 1024 * 1024;

export type PasswordRecord = { v: 1; algorithm: 'scrypt'; N: number; r: number; p: number; salt: string; key: string; setAt: number };
export type PasswordState = { kind: 'none' } | { kind: 'damaged' } | { kind: 'set'; record: PasswordRecord };

// Compared without case, spaces, signs and digits.
const COMMON = new Set(['passwordpassword', 'password', 'passphrase', 'mypassword', 'mypasswordis', 'thisismypassword', 'correcthorsebatterystaple', 'iloveyou', 'iloveyouiloveyou', 'letmein', 'letmeinletmein', 'letmeinplease', 'opensesame',
  'administrator', 'adminadminadmin', 'administratorpassword', 'changeme', 'changemechangeme', 'pleasechangeme', 'trustnoone', 'welcomewelcome', 'thequickbrownfox', 'thequickbrownfoxjumpsoverthelazydog', 'tobeornottobe',
  'maytheforcebewithyou', 'amateurradio', 'hamradio', 'hamradiohamradio', 'cqcqcqcqcq', 'cqcqcqcqcqcqcqcq', 'qwertyqwerty', 'qwertyqwertyqwerty', 'asdfasdfasdfasdf', 'abcabcabcabcabc']);
const ROWS = ['abcdefghijklmnopqrstuvwxyz', '0123456789', '1234567890', 'qwertyuiopasdfghjklzxcvbnm', 'qwertyuiop', 'asdfghjkl'];

/** Why this password is refused, or null if it is good enough. */
export function passwordFault(raw: string): string | null {
  const s = raw.normalize('NFC');
  const length = [...s].length;
  // The last one stands for text that could not be read.
  if (/[\x00-\x1f\x7f]|\u{fffd}/u.test(s)) return 'The password has characters that cannot be used.';
  if (length < 15) return 'Use at least 15 characters. Several words are fine.';
  if (length > 256) return 'Use at most 256 characters.';
  const plain = s.toLowerCase().replace(/\s/g, '');
  if (new Set(plain).size <= 1) return 'Do not repeat one character.';
  for (const row of ROWS) for (const line of [row, [...row].reverse().join('')]) if (line.repeat(Math.ceil(plain.length / line.length) + 1).includes(plain)) return 'Do not use a simple sequence.';
  const letters = plain.replace(/[^\p{L}]/gu, '');
  if (COMMON.has(letters) || letters === 'hamradiointel') return 'That password is too easy to guess.';
  return null;
}

const derive = (password: string, salt: Buffer) => new Promise<Buffer>((done, fail) => {
  scrypt(password.normalize('NFC'), salt, KEY_BYTES, { ...COST, maxmem: MAX_MEMORY }, (e, key) => { if (e) fail(e); else done(key); });
});
export async function hashPassword(password: string, now = Date.now()): Promise<PasswordRecord> {
  const salt = randomBytes(SALT_BYTES);
  return { v: 1, algorithm: 'scrypt', ...COST, salt: salt.toString('hex'), key: (await derive(password, salt)).toString('hex'), setAt: now };
}
export async function passwordMatches(password: string, r: PasswordRecord): Promise<boolean> {
  const want = Buffer.from(r.key, 'hex');
  const got = await derive(password, Buffer.from(r.salt, 'hex'));
  return got.length === want.length && timingSafeEqual(got, want);
}

function parseRecord(text: string): PasswordRecord {
  const r = JSON.parse(text);
  const hex = (v: unknown, bytes: number) => typeof v === 'string' && v.length === bytes * 2 && /^[0-9a-f]+$/.test(v);
  if (r?.v !== 1 || r.algorithm !== 'scrypt' || r.N !== COST.N || r.r !== COST.r || r.p !== COST.p || !hex(r.salt, SALT_BYTES) || !hex(r.key, KEY_BYTES) || !Number.isFinite(r.setAt)) throw new Error('Damaged');
  return r;
}

const NONE: PasswordState = { kind: 'none' };
const DAMAGED: PasswordState = { kind: 'damaged' };
let cache: { stamp: string; text: string; state: PasswordState } | null = null;
/**
 * What the password file says now. It is read again only after it changed, and gives the same object until its
 * content changes. Only a file that does not exist means "no password": any other trouble locks the server.
 */
export function readPassword(): PasswordState {
  try {
    const s = statSync(PASSWORD_FILE, { bigint: true });
    const stamp = [s.ino, s.size, s.mtimeNs, s.ctimeNs].join();
    if (cache?.stamp === stamp) return cache.state;
    const text = readFileSync(PASSWORD_FILE, 'utf8');
    if (cache?.text === text) cache.stamp = stamp;
    else cache = { stamp, text, state: { kind: 'set', record: parseRecord(text) } };
    return cache.state;
  } catch (e: any) { return e?.code === 'ENOENT' ? NONE : DAMAGED; }
}

/** The failures go first, so that a server that sees the new password cannot read old ones. */
export async function savePassword(password: string): Promise<void> {
  const record = await hashPassword(password);
  await rm(FAILURES_FILE, { force: true });
  await atomicWrite(PASSWORD_FILE, JSON.stringify(record) + '\n');
}
export async function removePassword(): Promise<void> {
  await rm(FAILURES_FILE, { force: true });
  await rm(PASSWORD_FILE, { force: true });
}
