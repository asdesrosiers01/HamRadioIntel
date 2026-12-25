// The rules that let nine features be built side by side, and the parts they are built on.
import assert from 'node:assert/strict';
import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { SECTIONS } from '../shared/features/index.ts';
import * as server from '../server/features/index.ts';
import { createHost, type Ctx, type ServerFeature } from '../server/core/feature.ts';
import { Blocked, supervise, type LinkApi } from '../server/core/supervise.ts';
import { sleep, until } from './helpers.ts';
import { links } from '../server/core/links.ts';

const IDS = ['aprs', 'balloons', 'hazards', 'nets', 'astro', 'dxneeded', 'logging', 'privileges', 'access'];
async function sources(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = dir + '/' + e.name;
    if (e.isDirectory()) out.push(...await sources(p)); else if (/\.tsx?$/.test(p)) out.push(p);
  }
  return out;
}
/** The project files that a file imports, from the project folder. */
async function imports(file: string): Promise<string[]> {
  const text = await readFile(file, 'utf8');
  return [...text.matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)].map((m) => path.posix.join(path.posix.dirname(file), m[1]));
}

test('every feature has its server module, page module, settings section and guide', async () => {
  for (const id of IDS) {
    assert.ok(SECTIONS.some((s) => s.id === id), id + ' section');
    for (const f of ['server/features/' + id + '/index.ts', 'src/features/' + id + '/index.ts', 'shared/features/' + id + '.ts', 'docs/' + id + '.md']) await access(f);
  }
  const list = Object.values(server).find(Array.isArray) as { id: string }[];
  assert.deepEqual(list.map((f) => f.id).sort(), [...IDS].sort());
});
test('shared code imports nothing from the server or the page', async () => {
  for (const f of await sources('shared')) for (const i of await imports(f)) assert.match(i, /^shared\//, f + ' imports ' + i);
});
test('the core knows no feature', async () => {
  for (const f of [...await sources('server/core'), ...await sources('server/notices')]) for (const i of await imports(f)) assert.ok(!i.includes('features/') || i === 'shared/features/index.ts', f + ' imports ' + i);
});
test('the server and the page do not import each other', async () => {
  for (const f of await sources('server')) for (const i of await imports(f)) assert.doesNotMatch(i, /^src\//, f + ' imports ' + i);
  for (const f of await sources('src')) for (const i of await imports(f)) assert.doesNotMatch(i, /^server\//, f + ' imports ' + i);
});
test('a feature imports no other feature', async () => {
  for (const f of [...await sources('server/features'), ...await sources('src/features')]) {
    const own = /features\/([^/]+)\//.exec(f)?.[1];
    if (!own) continue;
    for (const i of await imports(f)) {
      const other = /features\/([^/.]+)[/.]/.exec(i)?.[1];
      if (!other || other === own || other === 'types' || other === 'index' || i === 'src/features/privileges/TuneButton.tsx') continue;
      assert.fail(f + ' imports ' + i);
    }
  }
});
test('nothing private and no banned source is in the program', async () => {
  for (const dir of ['shared', 'server', 'src', 'scripts']) for (const f of await sources(dir)) assert.doesNotMatch(await readFile(f, 'utf8'), /api2?\.sota\.org\.uk|sotadata\.org\.uk/i, f);
});

const link = (name: string) => links().find((l) => l.name === name);
test('a link tries again with growing delays, and stops for good', async () => {
  const at: number[] = [];
  const stop = supervise({ name: 'Test retry', minMs: 40, maxMs: 100, open() { at.push(Date.now()); throw new Error('Refused'); } });
  await until('four tries', () => at.length >= 4);
  assert.match(link('Test retry')!.detail!, /Refused\. Trying again in/);
  assert.ok(at[1] - at[0] >= 35 && at[2] - at[1] >= 60, 'delays ' + at.map((t, i) => t - (at[i - 1] ?? t)));
  stop();
  const n = at.length;
  await sleep(250);
  assert.deepEqual([at.length, link('Test retry')!.state], [n, 'off']);
});
test('a silent link is closed and opened again; a blocked one is not', async () => {
  let opened = 0;
  let closed = 0;
  const old: LinkApi[] = [];
  const stop = supervise({ name: 'Test silence', minMs: 20, maxMs: 20, silenceMs: 60, open: (signal, api) => new Promise(() => { opened++; old.push(api); signal.addEventListener('abort', () => { closed++; }); api.up('hello'); }) });
  await until('a second try', () => opened >= 2);
  assert.ok(closed >= 1);
  stop();
  old[0].up('too late');
  assert.equal(link('Test silence')!.state, 'off');

  let tries = 0;
  const end = supervise({ name: 'Test blocked', minMs: 10, maxMs: 10, open() { tries++; throw new Blocked('Wrong password'); } });
  await sleep(100);
  assert.deepEqual([tries, link('Test blocked')!.state, link('Test blocked')!.detail], [1, 'blocked', 'Wrong password']);
  end();
});
test('only the features that use a changed setting start again, and one that fails leaves the rest working', () => {
  const seen: string[] = [];
  const ctx: Record<string, Ctx> = {};
  const make = (id: string, p: Partial<ServerFeature> = {}): ServerFeature => ({ id, sections: [id], start(c) { ctx[id] = c; seen.push('+' + id); c.link('Test ' + id, 'connected'); return () => { seen.push('-' + id); }; }, ...p });
  const h = createHost([make('bad', { start() { throw new Error('boom'); } }), make('a'), make('b', { sections: ['b', 'weather'], needs: ['location'] })]);
  h.start();
  assert.deepEqual(seen, ['+a', '+b']);
  assert.equal(link('bad')!.detail, 'Could not start: boom');
  h.changed(new Set(['section:a']));
  h.changed(new Set(['notify', 'callsign']));
  h.changed(new Set(['section:weather', 'location']));
  assert.deepEqual(seen.slice(2), ['-a', '+a', '-b', '+b']);
  const last = ctx.a;
  h.stop();
  last.link('Test a', 'connected');
  assert.deepEqual([last.signal.aborted, link('Test a')!.state, link('Test b')!.state], [true, 'off', 'off']);
});
