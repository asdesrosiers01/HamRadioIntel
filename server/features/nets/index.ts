// The user's own nets, their reminders, and the spotter outlook.
import { constants, copyFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Settings } from '../../../shared/features/nets.ts';
import { channel, onNow, parseNets, sessions, type Net, type NetsReply } from '../../../shared/nets.ts';
import type { NetLine } from '../../../shared/emergency.ts';
import { KINDS, type Finding, type Rule } from '../../../shared/notices.ts';
import { atomicWrite, DATA_DIR, parsePrivate } from '../../cache.ts';
import { section } from '../../config.ts';
import { exchange } from '../../core/exchange.ts';
import { HttpError, type Ctx, type ServerFeature } from '../../core/feature.ts';
import { outlook, spotterRule } from './spotter.ts';

const FILE = path.join(DATA_DIR, 'nets.json');
const MIN = 60000;
type Saved = { rev: number; nets: Net[]; /** Why the file could not be used. */ problem: string };

/** Read each time, so a file the user repairs works at once. */
async function load(): Promise<Saved> {
  let body: string;
  try { body = await readFile(FILE, 'utf8'); } catch (e: any) {
    return { rev: 0, nets: [], problem: e.code === 'ENOENT' ? '' : 'it could not be opened (' + (e.code ?? e.message) + ')' };
  }
  try {
    const v = parsePrivate(body);
    if (!Number.isSafeInteger(v?.rev)) throw new Error('it is not in the expected form');
    return { rev: v.rev, nets: parseNets(v.nets), problem: '' };
  } catch (e: any) { return { rev: 0, nets: [], problem: e.message }; }
}
/** Says where the damaged file went, until the next start. */
let kept = '';
function reply(s: Saved): NetsReply {
  const now = Date.now();
  return {
    rev: s.rev, nets: s.nets,
    sessions: s.nets.flatMap((n) => sessions(n, now, now + 7 * 86400000).map((x) => ({ id: n.id, ...x }))).sort((a, b) => a.start - b.start),
    onNow: s.nets.filter((n) => onNow(n, now)).map((n) => n.id),
    warning: s.problem ? 'Your saved nets could not be used: ' + s.problem + '. Repair nets.json in the data folder, or save a new list. The old file is then kept as a copy.' : kept,
  };
}

let queue: Promise<unknown> = Promise.resolve();
const inTurn = <T,>(job: () => Promise<T>): Promise<T> => { const p = queue.then(job); queue = p.catch(() => {}); return p; };
let push: Ctx['push'] | null = null;

const save = (body: any) => inTurn(async () => {
  const old = await load();
  if (body?.rev !== old.rev) throw new HttpError(409, 'Your nets changed in another window. Reload and try again.');
  const nets = parseNets(body.nets);
  try {
    if (old.problem) {
      const copy = FILE + '.broken-' + new Date().toISOString().replace(/[:.]/g, '-');
      await copyFile(FILE, copy, constants.COPYFILE_EXCL);
      kept = 'Your old net list could not be read. It is kept as ' + path.basename(copy) + '.';
    }
    // The time, so that a number is not used again after the file was lost.
    const rev = Math.max(old.rev + 1, Date.now());
    await atomicWrite(FILE, JSON.stringify({ rev, nets }, null, 2) + '\n');
    push?.('nets', { rev });
    return reply({ rev, nets, problem: '' });
  } catch (e: any) { throw new HttpError(500, 'Your nets could not be saved: ' + e.message); }
});

const hm = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
/** One finding for each session, from its lead time to its end. */
export const reminders = (nets: readonly Net[], leadMinutes: number, now: number): Finding[] =>
  nets.filter((n) => n.remind).flatMap((n) => sessions(n, now, now + leadMinutes * MIN + 1).map((s): Finding => ({
    key: n.id + ' ' + s.start, rank: 1, level: 'notice',
    title: 'Net: ' + n.name, body: [(s.start > now ? 'Starts at ' : 'Started at ') + hm(s.start) + ' by schedule.', channel(n)].filter(Boolean).join('\n'),
    why: 'You asked to be reminded of this net.', source: 'Your net list', observedAt: now, expiresAt: s.end, mhz: n.mhz, mode: n.mode, url: n.link,
  })));
const netRule: Rule = {
  kind: 'net', name: KINDS.net.name, everySec: 60, local: true,
  on: () => section<Settings>('nets').reminders,
  // Long enough that changing the lead time back and forth does not remind twice.
  clearMinutes: () => 5,
  async check(now) {
    const s = await load();
    if (s.problem) return { state: 'unknown', reason: 'Your saved nets could not be used: ' + s.problem };
    return { state: 'ok', findings: reminders(s.nets, section<Settings>('nets').leadMinutes, now) };
  },
};

exchange.nets = async (now) => {
  const s = await load();
  if (s.problem) throw new Error('Your saved nets could not be used: ' + s.problem);
  return s.nets.flatMap((n): NetLine[] => {
    const line = { name: n.name, hz: n.mhz === undefined ? null : Math.round(n.mhz * 1e6), mode: n.mode ?? '', tone: n.tone ?? '', repeater: n.repeater ?? '' };
    return n.rule.kind === 'activated' ? [{ ...line, id: n.id, start: null, end: null }] : sessions(n, now, now + 86400000).map((x) => ({ ...line, id: n.id + ' ' + x.start, ...x }));
  });
};

export const feature: ServerFeature = {
  id: 'nets', sections: ['nets.spotterOn'],
  routes(r) {
    r.get('nets', async () => reply(await load()));
    r.put('nets', (req) => save(req.body));
    r.get('nets/outlook', () => outlook());
  },
  start(ctx) { push = ctx.push; return () => { push = null; }; },
  rules: [netRule, spotterRule],
};
