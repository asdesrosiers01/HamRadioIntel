// Who is logged in, how long to wait after wrong passwords, and the queue for checking them.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { atomicWrite } from '../../cache.ts';
import { section } from '../../config.ts';
import type { Settings } from '../../../shared/features/access.ts';

const DAY = 86400000;
const MAX_SESSIONS = 50;
type Session = { from: number; used: number };
const idOf = (token: string) => createHash('sha256').update(token).digest('hex');

/** Kept in memory only, so a restart logs everyone out. The token itself is not kept, only its hash. */
export class Sessions {
  #all = new Map<string, Session>();
  #limits: () => Settings;
  #now: () => number;
  constructor(limits: () => Settings, now: () => number = Date.now) { this.#limits = limits; this.#now = now; }
  get size() { return this.#all.size; }
  #ended(s: Session) {
    const { sessionDays, idleDays } = this.#limits();
    return this.#now() - s.from >= sessionDays * DAY || this.#now() - s.used >= idleDays * DAY;
  }
  create(): string {
    for (const [id, s] of this.#all) if (this.#ended(s)) this.#all.delete(id);
    while (this.#all.size >= MAX_SESSIONS) this.#all.delete(this.#all.keys().next().value!);
    const token = randomBytes(32).toString('base64url');
    this.#all.set(idOf(token), { from: this.#now(), used: this.#now() });
    return token;
  }
  /** use: false looks without counting as activity. */
  valid(token: string, use = true): boolean {
    const id = idOf(token);
    const s = this.#all.get(id);
    if (!s) return false;
    if (this.#ended(s)) { this.#all.delete(id); return false; }
    if (use) s.used = this.#now();
    return true;
  }
  end(token: string) { this.#all.delete(idOf(token)); }
  endAll() { this.#all.clear(); }
}
export const sessions = new Sessions(() => section<Settings>('access'));

const MAX_WAIT = 15 * 60000;
const LOCK_AFTER = 100;
const MAX_CLIENTS = 200;
type Count = { n: number; at: number };
const isCount = (c: any): c is Count => Number.isInteger(c?.n) && c.n >= 0 && Number.isFinite(c.at);
const waitFor = (n: number) => (n ? Math.min(MAX_WAIT, 1000 * 2 ** (n - 1)) : 0);

/**
 * Counts wrong passwords. There is one account, so all of them count together; each address is also counted by
 * itself, so that a right login elsewhere does not clear its delay. The file names the password it belongs to
 * by setAt, so a new password starts from zero.
 */
export class Throttle {
  #all: Count = { n: 0, at: 0 };
  #clients = new Map<string, Count>();
  #file: string;
  #setAt: number;
  #now: () => number;
  constructor(file: string, setAt: number, now: () => number = Date.now) {
    this.#file = file;
    this.#setAt = setAt;
    this.#now = now;
    try {
      const d = JSON.parse(readFileSync(file, 'utf8'));
      if (!isCount(d?.all) || !Array.isArray(d.clients) || !d.clients.every((c: any) => Array.isArray(c) && typeof c[0] === 'string' && isCount(c[1]))) throw new Error('Damaged');
      if (d.setAt === setAt) { this.#all = d.all; this.#clients = new Map(d.clients); }
    } catch (e: any) {
      // The number of failures is not known, so the safe answer is the lock.
      if (e?.code !== 'ENOENT') this.#all = { n: LOCK_AFTER, at: now() };
    }
  }
  get locked() { return this.#all.n >= LOCK_AFTER; }
  #left(c: Count | undefined) {
    if (!c) return 0;
    // The clock was set back.
    if (c.at > this.#now()) c.at = this.#now();
    return Math.max(0, c.at + waitFor(c.n) - this.#now());
  }
  /** Milliseconds until this address may try again. */
  wait(client: string) { return Math.max(this.#left(this.#all), this.#left(this.#clients.get(client))); }
  async failed(client: string) {
    const at = this.#now();
    this.#all = { n: this.#all.n + 1, at };
    const n = (this.#clients.get(client)?.n ?? 0) + 1;
    this.#clients.delete(client);
    this.#clients.set(client, { n, at });
    while (this.#clients.size > MAX_CLIENTS) this.#clients.delete(this.#clients.keys().next().value!);
    await this.#save();
  }
  async succeeded(client: string) {
    if (!this.#all.n && !this.#clients.has(client)) return;
    this.#all = { n: 0, at: 0 };
    this.#clients.delete(client);
    await this.#save();
  }
  async #save() {
    try { await atomicWrite(this.#file, JSON.stringify({ setAt: this.#setAt, all: this.#all, clients: [...this.#clients] })); }
    catch (e: any) { console.error('Could not save the count of wrong passwords: ' + (e?.code ?? 'unknown error')); }
  }
}

/** Runs one job at a time, with at most this many waiting. Returns null when full. */
export function oneAtATime(waiting: number) {
  let held = 0;
  let last: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> | null => {
    if (held > waiting) return null;
    held++;
    const p = last.then(job).finally(() => { held--; });
    last = p.catch(() => {});
    return p;
  };
}
