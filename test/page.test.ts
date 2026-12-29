// The parts of the page that can run without a browser: the live stream, and the names of layers and panels.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createServer } from 'vite';
import { LIMITS, LOCAL } from '../shared/ages.ts';
import { until } from './helpers.ts';

class Stream extends EventTarget {
  static CLOSED = 2;
  static all: Stream[] = [];
  readyState = 1;
  constructor() { super(); Stream.all.push(this); }
  close() { this.readyState = 2; }
  open() { this.dispatchEvent(new Event('open')); }
  /** The server refused the stream, so the browser gives up on it. */
  refuse() { this.readyState = 2; this.dispatchEvent(new Event('error')); }
  drop() { this.readyState = 0; this.dispatchEvent(new Event('error')); }
  send(event: string, data: unknown) { this.dispatchEvent(new MessageEvent(event, { data: JSON.stringify(data) })); }
}
let asked: string[] = [];
const answers: Record<string, unknown> = { equipment: { mesh: { packets: [] } }, notices: { active: [] }, offline: { net: { state: 'online', lastOkAt: 1 }, packs: [], job: null }, config: { station: { callsign: 'N0CALL', settings: {} }, configured: true, warnings: [] } };
const later = globalThis.setTimeout;
Object.assign(globalThis, {
  window: globalThis, innerWidth: 1200, EventSource: Stream, document: { hidden: false },
  localStorage: { getItem: () => null, setItem() {} },
  fetch: async (u: string) => { const p = u.replace('/api/', ''); asked.push(p); return new Response(JSON.stringify(answers[p])); },
});
const store = await import('../src/store.ts');
const now = () => Stream.all.at(-1)!;
/** The page waits seconds before it connects again, so its timers run a hundred times faster here. */
const fast = async (job: () => Promise<void>) => {
  globalThis.setTimeout = ((f: () => void, ms = 0) => later(f, ms / 100)) as any;
  try { await job(); } finally { globalThis.setTimeout = later; }
};
beforeEach(() => { store.disconnectLive(); Stream.all = []; asked = []; store.setState({ decodes: [] }); });

test('after a refused stream the page reads the settings again', () => fast(async () => {
  store.connectLive();
  now().open();
  now().refuse();
  await until('a new stream', () => Stream.all.length === 2);
  asked = [];
  now().open();
  assert.deepEqual(asked.sort(), ['config', 'equipment', 'notices', 'offline']);
  now().drop();
  asked = [];
  now().open();
  assert.deepEqual([asked.sort(), Stream.all.length], [['config', 'equipment', 'notices', 'offline'], 2], 'the same when the browser reconnects');
}));
test('connecting again closes the earlier stream, and nothing comes twice', () => fast(async () => {
  store.connectLive();
  store.connectLive();
  assert.deepEqual(Stream.all.map((s) => s.readyState), [2, 1]);
  now().send('decode', { message: 'CQ N0CALL' });
  assert.equal(store.getState().decodes.length, 1);
  now().refuse();
  store.disconnectLive();
  await new Promise((r) => later(r, 200));
  assert.equal(Stream.all.length, 2, 'a page that is gone does not connect again');
}));
test('a feature hears its own events on the shared stream', () => {
  const got: unknown[] = [];
  const early = store.onLive('aprs', (d) => got.push(['early', d]));
  store.connectLive();
  const bad = store.onLive('aprs', () => { throw new Error('An error on purpose'); });
  const late = store.onLive('test-late', (d) => got.push(['late', d]));
  const opened = store.onLive('open', () => got.push('open'));
  const print = console.error;
  console.error = () => {};
  try { now().open(); now().send('aprs', 1); now().send('test-late', 2); } finally { console.error = print; }
  assert.deepEqual(got, ['open', ['early', 1], ['late', 2]]);
  for (const end of [early, bad, late, opened]) end();
  now().send('aprs', 3);
  store.connectLive();
  now().send('aprs', 4);
  assert.deepEqual([got.length, Stream.all.length], [3, 2]);
});
test('a contact that was not saved gives an urgent message', () => fast(async () => {
  store.connectLive();
  now().send('log', { error: 'A contact was not saved' });
  const t = store.getState().toasts.at(-1)!;
  assert.deepEqual([t.text, t.urgent], ['A contact was not saved', true]);
}));
test('a form sends only what was changed in it', () => {
  const a = { callsign: 'N0CALL', lat: 1, radios: [{ id: 'r' }], integrations: { rigctld: { port: 1 }, wsjtx: { port: 2 } } };
  assert.deepEqual(store.edits(a, structuredClone(a)), {});
  assert.deepEqual(store.edits(a, { ...a, lat: 2, integrations: { rigctld: { port: 1 }, wsjtx: { port: 3 } } }), { lat: 2, integrations: { wsjtx: { port: 3 } } });
});

test('the page knows what it heard last, and that the program or the Internet is back', () => fast(async () => {
  const usual = globalThis.fetch;
  let back = 0;
  const count = () => { back++; };
  store.onBack.add(count);
  store.connectLive();
  now().open();
  await until('the first replies', () => store.getState().net?.state === 'online');
  globalThis.fetch = (async () => new Response('[]', { headers: { 'X-HRI-Stale': '[["Some feed",5]]' } })) as any;
  await store.api('quakes');
  assert.deepEqual(store.replies.get('quakes')!.stale, [['Some feed', 5]]);
  const { at } = store.replies.get('quakes')!;
  globalThis.fetch = (async () => new Response('{"error":"x"}', { status: 502 })) as any;
  await assert.rejects(store.api('quakes'));
  assert.deepEqual(store.replies.get('quakes'), { at, stale: [['Some feed', 5]], failed: true });
  assert.equal(store.getState().lost, null, 'an error is still an answer');

  globalThis.fetch = (async () => { throw new TypeError('gone'); }) as any;
  now().drop();
  await until('lost', () => store.getState().lost);
  assert.ok(store.getState().lost!.contact);
  globalThis.fetch = usual;
  now().open();
  assert.deepEqual([store.getState().lost, back], [null, 1]);
  now().send('offline', { net: { state: 'offline', lastOkAt: 1 }, packs: [], job: null });
  assert.equal(back, 1);
  now().send('offline', { net: { state: 'online', lastOkAt: 2 }, packs: [], job: null });
  assert.equal(back, 2);
  store.onBack.delete(count);
}));

test('no two layers or panels share a name', async () => {
  // Vite reads the page files as the build does, with their styles and components.
  const vite = await createServer({ server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
  after(() => vite.close());
  const { LAYERS } = await vite.ssrLoadModule('/src/map/layers.ts') as typeof import('../src/map/layers.ts');
  const { FEATURES } = await vite.ssrLoadModule('/src/features/index.ts') as typeof import('../src/features/index.ts');
  const twice = (names: string[]) => names.filter((n, i) => names.indexOf(n) !== i);
  const ids = LAYERS.map((l) => l.id);
  assert.ok(ids.length > 30);
  assert.deepEqual(twice(ids), [], 'layer ids');
  assert.deepEqual(ids.filter((id) => !LIMITS[id] && !LOCAL.includes(id)), [], 'layers without a rule for their age in shared/ages.ts');
  assert.deepEqual([...Object.keys(LIMITS), ...LOCAL].filter((id) => !ids.includes(id)), [], 'rules without a layer');
  // The map itself uses these, and adds endings such as -0 and -trail to the id of a layer.
  for (const id of ids) assert.doesNotMatch(id, /^(sea|land|lakes|earth|streets|base-.*|slot-.*|.*-trail|.*-\d+)$/);
  assert.deepEqual(twice(FEATURES.flatMap((f) => f.panels ?? []).map((p) => p.slot + ' ' + p.title)), [], 'panels of one tab');
});
