// The radio plan and the status board, kept in the data folder, which git ignores.
import { readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, atomicWrite, parsePrivate } from '../../cache.ts';
import { isConfigured, station } from '../../config.ts';
import { HttpError } from '../../core/feature.ts';
import { clockText, defaultPlan, emptyBoard, parseBoardLine, parsePlan, type Board, type BoardKey, type Plan } from '../../../shared/emergency.ts';

const FILE = path.join(DATA_DIR, 'emergency.json');
type Saved = { rev: number; plan: Plan; previous: Plan | null; board: Board };
let held: Saved | null = null;
/** Said on the page until the next start. */
let damaged = '';
export const damage = () => damaged;

const fresh = (): Plan => defaultPlan(Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', isConfigured() ? station().callsign : '');
function read(v: any): Saved {
  if (!Number.isSafeInteger(v?.rev)) throw new Error('not in the expected form');
  const board = emptyBoard();
  for (const key of Object.keys(board) as BoardKey[]) if (v.board?.[key]) { const { line } = parseBoardLine({ ...v.board[key], key }); board[key] = { ...line, at: Number.isFinite(v.board[key].at) ? v.board[key].at : null }; }
  return { rev: v.rev, plan: parsePlan(v.plan), previous: v.previous ? parsePlan(v.previous) : null, board };
}
let reading: Promise<Saved> | null = null;
const load = (): Promise<Saved> => (reading ??= (async () => {
  if (held) return held;
  let body: string;
  try { body = await readFile(FILE, 'utf8'); } catch (e: any) {
    if (e.code === 'ENOENT') return { rev: 0, plan: fresh(), previous: null, board: emptyBoard() };
    throw new HttpError(500, 'Your radio plan could not be opened (' + e.code + ')');
  }
  try { return (held = read(parsePrivate(body))); } catch {
    const copy = FILE + '.broken-' + Date.now();
    // If the damaged file cannot be moved away, nothing may be saved over it.
    await rename(FILE, copy).catch((e) => { throw new HttpError(500, 'Your saved radio plan is damaged and could not be moved aside (' + e.code + ')'); });
    damaged = 'Your saved radio plan and status could not be read. The old file is kept as ' + path.basename(copy) + ' in the data folder.';
    return (held = { rev: 0, plan: fresh(), previous: null, board: emptyBoard() });
  }
})().finally(() => { reading = null; }));

let queue: Promise<unknown> = Promise.resolve();
/** One change at a time. Memory changes only after the file is written. */
function change(job: (old: Saved) => Saved): Promise<Saved> {
  const p = queue.then(async () => {
    const next = job(await load());
    try { await atomicWrite(FILE, JSON.stringify({ version: 1, ...next }, null, 2) + '\n'); } catch (e: any) { throw new HttpError(500, 'It could not be saved (' + (e.code ?? e.message) + ')'); }
    return (held = next);
  });
  queue = p.catch(() => {});
  return p;
}
const same = (rev: unknown, old: Saved) => { if (rev !== old.rev) throw new HttpError(409, 'The plan was changed on another page. Load that version first.'); };
export const saved = load;
export const savePlan = (body: any) => change((old) => {
  same(body?.rev, old);
  const plan = parsePlan({ ...body?.plan, preparedAt: '2000-01-01T00:00' });
  return { ...old, rev: old.rev + 1, plan: { ...plan, preparedAt: clockText(plan.zoneName, Date.now()) } };
});
export const newPlan = (body: any) => change((old) => { same(body?.rev, old); return { ...old, rev: old.rev + 1, plan: fresh(), previous: old.plan }; });
export const swapPlan = (body: any) => change((old) => {
  same(body?.rev, old);
  if (!old.previous) throw new HttpError(409, 'There is no previous plan');
  return { ...old, rev: old.rev + 1, plan: old.previous, previous: old.plan };
});
export const setBoard = (body: any) => change((old) => { const { key, line } = parseBoardLine(body); return { ...old, board: { ...old.board, [key]: { ...line, at: Date.now() } } }; });
