// The optional login: who is let in, the password, the delays and the sessions. Passwords are made up here and never printed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { startServer, until, type Reply, type StartOptions, type TestServer } from './helpers.ts';

type H = Record<string, string>;
const ROOT = await mkdtemp(path.join(os.tmpdir(), 'hri-access-'));
// These modules read the folder when they load.
process.env.HRI_DATA_DIR = path.join(ROOT, 'data');
const pw = await import('../server/features/access/password.ts');
const { Sessions, Throttle, oneAtATime } = await import('../server/features/access/sessions.ts');
const { run } = await import('../scripts/set-password.ts');
after(() => rm(ROOT, { recursive: true, force: true }));

const newPassword = () => randomBytes(18).toString('base64url');
const HOST = 'device.example.ts.net';
const JSON_HEADERS: H = { 'Content-Type': 'application/json', 'X-HRI': '1' };
const HTTPS: H = { Host: HOST, 'X-Forwarded-For': '100.64.0.9', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': HOST };
const NEEDS_PASSWORD = 'Set a password on the server first: npm run set-password';

/** Runs the real script with this text on its input. */
const script = (dir: string, input: string, args: string[] = []) => new Promise<{ code: number | null; text: string }>((done) => {
  const c = spawn(process.execPath, ['scripts/set-password.ts', ...args], { env: { ...process.env, HRI_DATA_DIR: path.join(dir, 'data') }, stdio: 'pipe' });
  let text = '';
  c.stdout.on('data', (d) => { text += d; });
  c.stderr.on('data', (d) => { text += d; });
  c.stdin.on('error', () => {});
  c.once('close', (code) => done({ code, text }));
  c.stdin.end(input);
});
const setPassword = async (dir: string, password: string) => { const r = await script(dir, password + '\n'); assert.equal(r.code, 0, r.text); return r; };
const login = (s: TestServer, password: unknown, headers: H = {}) => s.raw('POST', 'login', { ...JSON_HEADERS, ...headers }, JSON.stringify({ password }));
const cookieOf = (r: Reply) => { assert.equal(r.status, 200, r.body); return String(r.headers['set-cookie']![0]).split(';')[0]; };
const enter = async (s: TestServer, password: string, headers: H = {}) => cookieOf(await login(s, password, headers));
/** A server with a password. */
async function guarded(o: StartOptions = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hri-'));
  const password = newPassword();
  await setPassword(dir, password);
  const s = await startServer({ settings: {}, ...o, dir, env: { HRI_ALLOWED_HOSTS: HOST, ...o.env } });
  return { s, dir, password };
}

test('without a password only this computer is answered', async () => {
  const s = await startServer({ env: { HRI_ALLOWED_HOSTS: HOST } });
  try {
    assert.equal((await s.raw('GET', 'config')).status, 200);
    assert.deepEqual((await s.raw('GET', 'access')).json, { required: false, loggedIn: false });
    const others: H[] = [{ 'X-Forwarded-For': '100.64.0.9' }, { 'x-forwarded-proto': 'https' }, { Forwarded: 'for=192.0.2.1' }, { 'Tailscale-User-Login': 'someone@example.com' }, { Host: HOST }, HTTPS];
    for (const h of others) {
      for (const p of ['config', 'access', '/']) { const r = await s.raw('GET', p, h); assert.deepEqual([r.status, r.json?.error ?? r.body], [403, NEEDS_PASSWORD], p + JSON.stringify(h)); }
      assert.equal((await s.live(h)).status, 403);
      assert.equal((await s.raw('PUT', 'settings/aurora', { ...JSON_HEADERS, ...h }, '{"kp":7}')).status, 403);
    }
    assert.equal((await login(s, newPassword())).status, 409);
  } finally { await s.stop(); }
});

test('with a password', async (t) => {
  // The routes are read from the router of the running server, so that a new one is checked too.
  const routesFile = path.join(ROOT, 'routes.json');
  const preload = path.join(ROOT, 'routes.mjs');
  await writeFile(preload, `import { createRequire } from 'node:module'; import { writeFileSync } from 'node:fs';
    const app = createRequire(process.cwd() + '/')('express').application; const listen = app.listen;
    app.listen = function (...a) { writeFileSync(${JSON.stringify(routesFile)}, JSON.stringify(this.router.stack.filter((l) => l.route).flatMap((l) => Object.keys(l.route.methods).map((m) => [m.toUpperCase(), l.route.path])))); return listen.apply(this, a); };`);
  const { s, dir, password } = await guarded({ env: { NODE_OPTIONS: '--import=' + pathToFileURL(preload), HRI_HEARTBEAT_MS: '100' } });
  const bodies: string[] = [];
  const raw = async (...a: Parameters<TestServer['raw']>) => { const r = await s.raw(...a); bodies.push(r.body); return r; };
  const cookies: string[] = [];
  const inside = async (h: H = {}) => { const c = await enter(s, password, h); cookies.push(c); return c; };
  try {
    await t.test('every address needs a login, except three', async () => {
      const routes = JSON.parse(await readFile(routesFile, 'utf8')) as [string, string][];
      assert.ok(routes.length > 45, String(routes.length));
      assert.ok(routes.some(([, p]) => p === '/api/live') && routes.some(([, p]) => p === '/api/access/logout-all'));
      const open = ['GET /api/access', 'POST /api/login', 'POST /api/logout'];
      for (const [method, route] of routes) {
        const p = route.replace(/:\w+/g, 'x');
        if (open.includes(method + ' ' + route)) continue;
        for (const h of [{}, HTTPS, { Cookie: 'hri-local=wrong; __Host-hri=wrong' }, { 'Tailscale-User-Login': 'someone@example.com' }] as H[]) {
          const r = await raw(method, p, { ...(method === 'GET' ? {} : JSON_HEADERS), ...h }, method === 'GET' ? '' : '{}');
          assert.equal(r.status, 401, method + ' ' + p);
          assert.equal(r.headers['cache-control'], 'no-store');
        }
      }
      for (const p of ['/API/config', '/api/config/', '/api/nothing', '/api//config', '/api/access/x']) assert.equal((await raw('GET', p)).status, 401, p);
      assert.equal((await raw('HEAD', 'config')).status, 401);
      assert.notEqual((await raw('GET', '/%61pi/config')).status, 200);
      assert.deepEqual((await raw('GET', 'access')).json, { required: true, loggedIn: false });
      assert.equal((await raw('POST', 'login', JSON_HEADERS, '{}')).status, 400);
      assert.equal((await raw('POST', 'logout', JSON_HEADERS, '{}')).status, 200);
      assert.equal((await raw('GET', '/')).status, 404, 'the page itself is public (these tests have no page to show)');
    });
    await t.test('the right password gives a cookie that fits the connection', async () => {
      const here = await login(s, password);
      cookies.push(cookieOf(here));
      assert.match(here.headers['set-cookie']![0], /^hri-local=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
      const far = await login(s, password, HTTPS);
      cookies.push(cookieOf(far));
      assert.match(far.headers['set-cookie']![0], /^__Host-hri=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
      assert.equal((await raw('GET', 'config', { Cookie: cookieOf(here) })).status, 200);
      assert.equal((await raw('GET', 'config', { Cookie: 'hri-local=other; ' + cookieOf(here) })).status, 200);
      assert.deepEqual((await raw('GET', 'access', { ...HTTPS, Cookie: cookieOf(far) })).json, { required: true, loggedIn: true });
      assert.equal((await raw('GET', 'config', { Cookie: cookieOf(far).replace('__Host-hri', 'hri-local') + 'x' })).status, 401);
      const plain = await login(s, password, { Host: HOST });
      assert.deepEqual([plain.status, plain.json.error, plain.headers['set-cookie']], [403, 'Use HTTPS, for example through Tailscale Serve.', undefined]);
    });
    await t.test('Tailscale Funnel is always refused', async () => {
      const cookie = await inside(HTTPS);
      for (const h of [{}, { Cookie: cookie }] as H[]) for (const p of ['config', 'access', '/']) assert.equal((await raw('GET', p, { ...HTTPS, ...h, 'Tailscale-Funnel-Request': '?1' })).status, 403);
    });
    await t.test('writes come only from the page itself', async () => {
      const Cookie = await inside();
      const write = async (h: H, leave = '') => { const all: H = { ...JSON_HEADERS, Cookie, ...h }; delete all[leave]; return (await raw('PUT', 'settings/aurora', all, '{"kp":7}')).status; };
      const here = 'http://127.0.0.1:' + s.port;
      assert.deepEqual([await write({}), await write({ Origin: here }), await write({ 'Sec-Fetch-Site': 'same-origin' })], [200, 200, 200]);
      assert.equal(await write({ 'Sec-Fetch-Site': 'same-origin', Origin: 'http://127.0.0.1:5173' }), 200, 'the development server');
      assert.equal(await write({}, 'X-HRI'), 403);
      assert.equal(await write({ 'Content-Type': 'text/plain' }), 415);
      for (const site of ['cross-site', 'same-site', 'none', 'nonsense', '']) assert.equal(await write({ 'Sec-Fetch-Site': site, Origin: here }), 403, site);
      for (const o of ['http://127.0.0.1:' + (s.port - 1), 'https://127.0.0.1:' + s.port, 'http://localhost:' + s.port, 'http://127.0.0.1', 'null', '']) assert.equal(await write({ Origin: o }), 403, o);
      const far = await inside(HTTPS);
      assert.equal(await write({ ...HTTPS, Cookie: far, Origin: 'https://' + HOST }), 200);
      assert.equal(await write({ ...HTTPS, Cookie: far, Origin: 'http://' + HOST }), 403);
      for (const p of ['login', 'logout']) for (const h of [{ 'Sec-Fetch-Site': 'cross-site' }, { Origin: 'https://evil.example' }, { 'X-HRI': '' }] as H[]) assert.equal((await raw('POST', p, { ...JSON_HEADERS, ...h }, '{}')).status, 403);
    });
    await t.test('logout ends the session and its live stream; logout everywhere ends all', async () => {
      const [a, b] = [await inside(), await inside()];
      const [liveA, liveB] = [await s.live({ Cookie: a }), await s.live({ Cookie: b })];
      assert.deepEqual([liveA.status, liveB.status], [200, 200]);
      const out = await raw('POST', 'logout', { ...JSON_HEADERS, Cookie: a }, '{}');
      assert.match(out.headers['set-cookie']![0], /^hri-local=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0$/);
      await until('the stream to close', () => !liveA.isOpen(), 3000);
      assert.ok(liveB.isOpen());
      assert.deepEqual([(await raw('GET', 'config', { Cookie: a })).status, (await raw('GET', 'config', { Cookie: b })).status], [401, 200]);
      assert.equal((await raw('POST', 'access/logout-all', { ...JSON_HEADERS, Cookie: b }, '{}')).status, 200);
      await until('the other stream to close', () => !liveB.isOpen(), 3000);
      assert.equal((await raw('GET', 'config', { Cookie: b })).status, 401);
    });
    await t.test('a login that is too long or not readable is refused before any check', async () => {
      const big = await raw('POST', 'login', JSON_HEADERS, JSON.stringify({ password: 'x'.repeat(3000) }));
      assert.equal(big.status, 413);
      const bad = await raw('POST', 'login', JSON_HEADERS, '{"password": ' + password + '}');
      assert.equal(bad.status, 400);
      for (const body of ['', 'null', '[]', '{"password":null}', '{"password":["x"]}', '{"password":{"length":20}}']) assert.equal((await raw('POST', 'login', JSON_HEADERS, body)).status, 400, body);
      await assert.rejects(access(path.join(dir, 'data', 'access-failures.json')), 'none of these counts as a wrong password');
    });
    await t.test('of five logins at once, one is told to wait', async () => {
      const all = await Promise.all(Array.from({ length: 5 }, () => login(s, password)));
      assert.deepEqual(all.map((r) => r.status).sort(), [200, 200, 200, 200, 429]);
      assert.ok(Number(all.find((r) => r.status === 429)!.headers['retry-after']) > 0);
    });
    await t.test('a wrong password makes everyone wait, whatever address is claimed', async () => {
      const wrong = await login(s, newPassword(), HTTPS);
      bodies.push(wrong.body);
      assert.deepEqual([wrong.status, wrong.json.error, wrong.headers['retry-after']], [401, 'That password is not right.', '1']);
      const next = await Promise.all([1, 2, 3].map((n) => login(s, password, { ...HTTPS, 'X-Forwarded-For': '198.51.100.' + n })));
      for (const r of next) assert.deepEqual([r.status, r.headers['retry-after']], [429, '1']);
    });
    await t.test('a changed password ends every session, without a restart', async () => {
      await new Promise((r) => setTimeout(r, 1100));
      const Cookie = await inside();
      const page = await s.live({ Cookie });
      const second = newPassword();
      const told = await setPassword(dir, second);
      assert.equal((await raw('GET', 'config', { Cookie })).status, 401);
      await until('the stream to close', () => !page.isOpen(), 3000);
      assert.equal((await login(s, password)).status, 401);
      await new Promise((r) => setTimeout(r, 1100));
      const again = await enter(s, second);
      assert.equal((await raw('GET', 'config', { Cookie: again })).status, 200);

      // Nothing secret may come out.
      const { salt, key } = JSON.parse(await readFile(path.join(dir, 'data', 'access.json'), 'utf8'));
      const all = bodies.join('\n') + s.output() + told.text;
      for (const secret of [salt, key, password, second, ...cookies.map((c) => c.split('=')[1])]) assert.ok(!all.includes(secret), 'a secret came out');

      assert.equal((await script(dir, 'no\n', ['--remove'])).code, 1);
      assert.equal((await raw('GET', 'config')).status, 401);
      assert.equal((await script(dir, 'yes\n', ['--remove'])).code, 0);
      assert.equal((await raw('GET', 'config')).status, 200);
      assert.equal((await raw('GET', 'config', HTTPS)).status, 403);
    });
  } finally { await s.stop(); }
});

test('a damaged password file locks everything', async () => {
  const { s, dir, password } = await guarded();
  const file = path.join(dir, 'data', 'access.json');
  try {
    const good = JSON.parse(await readFile(file, 'utf8'));
    const Cookie = await enter(s, password);
    const bad = ['', '{', 'null', '[]', '{}', JSON.stringify({ ...good, key: '' }), JSON.stringify({ ...good, key: good.key.slice(2) }), JSON.stringify({ ...good, N: 1 }), JSON.stringify({ ...good, salt: 5 }), JSON.stringify(good).slice(0, -9)];
    for (const text of [...bad, null]) {
      // null: something that is not a file is in its place.
      if (text === null) { await rm(file); await mkdir(file); } else await writeFile(file, text);
      for (const [m, p] of [['GET', 'config'], ['GET', 'access'], ['GET', 'live'], ['POST', 'login'], ['POST', 'logout'], ['PUT', 'settings/aurora']]) {
        const r = await s.raw(m, p, { ...(m === 'GET' ? {} : JSON_HEADERS), Cookie }, m === 'GET' ? '' : JSON.stringify({ password }));
        assert.deepEqual([r.status, r.json.error], [503, 'The password file is damaged. Run npm run set-password on the server.'], m + ' ' + p);
      }
    }
    await rm(file, { recursive: true });
    await writeFile(file, '{');
    const second = newPassword();
    await setPassword(dir, second);
    assert.equal((await s.raw('GET', 'config', { Cookie })).status, 401);
    await enter(s, second);
  } finally { await s.stop(); }
});

test('the delays and the lock outlive a restart, and a new password clears them', async () => {
  let { s, dir, password } = await guarded();
  const failures = path.join(dir, 'data', 'access-failures.json');
  const { setAt } = JSON.parse(await readFile(path.join(dir, 'data', 'access.json'), 'utf8'));
  const restart = async (text: string) => { await s.stop(true); await writeFile(failures, text); s = await startServer({ dir }); };
  try {
    await restart(JSON.stringify({ setAt, all: { n: 12, at: Date.now() }, clients: [] }));
    const wait = await login(s, password);
    assert.equal(wait.status, 429);
    assert.ok(Number(wait.headers['retry-after']) > 800);
    await restart(JSON.stringify({ setAt, all: { n: 99, at: Date.now() - 3600000 }, clients: [] }));
    assert.equal((await login(s, newPassword())).status, 401);
    assert.equal((await login(s, password)).status, 403);
    await restart(await readFile(failures, 'utf8'));
    assert.equal((await login(s, password)).status, 403, 'still locked');
    await restart('{"all":');
    assert.equal((await login(s, password)).status, 403, 'an unreadable count is a lock');
    const second = newPassword();
    await setPassword(dir, second);
    await assert.rejects(access(failures));
    await enter(s, second);
  } finally { await s.stop(); }
});

test('delays double to 15 minutes, and 100 failures lock', async () => {
  let now = 1e12;
  const file = path.join(ROOT, 'failures.json');
  const t = new Throttle(file, 1, () => now);
  const waits: number[] = [];
  for (let i = 0; i < 99; i++) { await t.failed('client' + i); waits.push(t.wait('new')); now += t.wait('new'); assert.equal(t.wait('new'), 0); }
  assert.deepEqual(waits.slice(0, 11), [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 900].map((x) => x * 1000));
  assert.equal(waits.at(-1), 900000);
  assert.equal(t.locked, false);
  await t.failed('last');
  assert.ok(t.locked);
  assert.ok(new Throttle(file, 1, () => now).locked);
  assert.equal(new Throttle(file, 2, () => now).locked, false, 'the counts of an older password');
});
test('a right login does not clear the delay of another address, and a clock set back does not lengthen it', async () => {
  let now = 1e12;
  const t = new Throttle(path.join(ROOT, 'clients.json'), 1, () => now);
  for (let i = 0; i < 8; i++) await t.failed('bad');
  now += 60000;
  await t.succeeded('owner');
  assert.deepEqual([t.wait('owner'), t.wait('bad')], [0, 68000]);
  now -= 86400000;
  assert.equal(t.wait('bad'), 128000);
  now += 128000;
  assert.equal(t.wait('bad'), 0);
});
test('sessions end at both limits, and the 51st drops the oldest', () => {
  const day = 86400000;
  let now = 1e12;
  const limits = { sessionDays: 30, idleDays: 7 };
  const s = new Sessions(() => limits, () => now);
  const idle = s.create();
  const used = s.create();
  for (let d = 1; d < 30; d++) { now += day; assert.ok(s.valid(used)); if (d < 7) assert.ok(s.valid(idle, false)); }
  assert.equal(s.valid(idle), false);
  now += day;
  assert.equal(s.valid(used), false);
  const all = Array.from({ length: 51 }, () => s.create());
  assert.deepEqual([s.size, s.valid(all[0]), s.valid(all[1]), s.valid(all[50])], [50, false, true, true]);
  s.endAll();
  assert.equal(s.valid(all[50]), false);
});
test('hashes run one at a time, with three waiting, and one that fails does not block the rest', async () => {
  let [running, most] = [0, 0];
  const add = oneAtATime(3);
  const job = async () => { most = Math.max(most, ++running); await new Promise((r) => setTimeout(r, 20)); running--; };
  const jobs = [add(async () => { await job(); throw new Error('on purpose'); }), add(job), add(job), add(job), add(job)];
  assert.deepEqual(jobs.map((j) => j === null), [false, false, false, false, true]);
  await Promise.allSettled(jobs);
  assert.equal(most, 1);
  assert.notEqual(add(job), null);
});

test('weak passwords are refused', async () => {
  for (const p of ['x7-kettle-moor', 'a'.repeat(20), '123456789012345', '0123456789012345', 'abcdefghijklmnop', 'ponmlkjihgfedcba', 'qwertyuiopasdfgh', 'Password Password 1', 'correct horse battery staple', 'HamRadioIntel 2026', '73hamradiointel73', 'kettle\tmoor-lantern', 'k'.repeat(10) + '9'.repeat(250)]) assert.ok(pw.passwordFault(p), 'refused: ' + p.slice(0, 30));
  for (const p of ['kettle moor lantern', 'hamradiointel kettle moor', newPassword(), 'é'.repeat(8) + 'kettle moor']) assert.equal(pw.passwordFault(p), null);
  // Letters with a separate accent count as one, and are the same password.
  assert.ok(pw.passwordFault('e\u{301}'.repeat(7) + 'kettle'));
  const record = await pw.hashPassword('kettle moor caf\u{e9}');
  assert.deepEqual([await pw.passwordMatches('kettle moor cafe\u{301}', record), await pw.passwordMatches('kettle moor cafe', record)], [true, false]);
});

/** Types these lines at the script as at a terminal. */
async function typed(lines: string[], args: string[] = []) {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  let text = '';
  const out = { write(s: string) { text += s; if (/: $/.test(s)) setImmediate(() => input.write(lines.shift() ?? '\x03')); } };
  return { code: await run(args, input, out), text };
}
test('set-password asks twice, shows nothing, and takes no password from the command line', async (t) => {
  const saved = () => access(pw.PASSWORD_FILE).then(() => true, () => false);
  const [a, b] = [newPassword(), newPassword()];
  const differ = await typed([a + '\r', b + '\r']);
  assert.equal(differ.code, 1);
  assert.match(differ.text, /not the same/);
  assert.equal((await typed(['\x03'])).code, 1);
  assert.equal((await typed([a + '\r'])).code, 1);
  assert.match((await typed(['x7-kettle-moor\r'])).text, /at least 15/);
  for (const args of [[a], ['--remove', a], ['--password=' + a]]) { const r = await script(ROOT, '', args); assert.equal(r.code, 1); assert.match(r.text, /Do not put the password on the command line/); assert.ok(!r.text.includes(a)); }
  for (const input of ['', '\n', 'x7-kettle-moor\n', 'passwordpassword\n']) assert.equal((await script(ROOT, input)).code, 1);
  assert.equal(await saved(), false);
  const good = await typed([a + 'zz\x7f\x1b[D\x08\r', a + '\r']);
  assert.equal(good.code, 0);
  assert.ok(!(differ.text + good.text).includes(a), 'the password was shown');
  const state = pw.readPassword();
  assert.ok(state.kind === 'set' && await pw.passwordMatches(a, state.record));
  assert.equal((await script(ROOT, '\u{feff}' + b + '\r\nmore\r\n')).code, 0, 'from a pipe, as Windows PowerShell sends it');
  const now = pw.readPassword();
  assert.ok(now.kind === 'set' && await pw.passwordMatches(b, now.record));
  assert.equal((await typed(['no\r'], ['--remove'])).code, 1);
  assert.ok(await saved());
  assert.equal((await typed(['yes\r'], ['--remove'])).code, 0);
  assert.equal(await saved(), false);
});
