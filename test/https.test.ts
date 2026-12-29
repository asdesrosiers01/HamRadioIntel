// HTTPS answered by the server itself, as in a container on a home network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { X509Certificate, createPrivateKey, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { makeCertificate } from '../scripts/make-cert.ts';
import { startServer } from './helpers.ts';

const HOST = '192.0.2.10';
const run = (script: string, dir: string, env: Record<string, string> = {}, input = '', args: string[] = []) =>
  spawnSync(process.execPath, [script, ...args], { env: { ...process.env, HRI_DATA_DIR: path.join(dir, 'data'), ...env }, input, encoding: 'utf8' });
const temp = () => mkdtemp(path.join(os.tmpdir(), 'hri-tls-'));

test('the certificate names the server, and the key belongs to it', () => {
  const { cert, key } = makeCertificate([HOST, 'nas.example']);
  const c = new X509Certificate(cert);
  assert.equal(c.checkIP(HOST), HOST);
  assert.equal(c.checkHost('nas.example'), 'nas.example');
  assert.equal(c.checkIP('192.0.2.11'), undefined);
  assert.equal(c.ca, false);
  assert.ok(c.checkPrivateKey(createPrivateKey(key)) && c.verify(c.publicKey));
  const days = (Date.parse(c.validTo) - Date.now()) / 86400000;
  assert.ok(days > 824 && days < 826, String(days));
  assert.throws(() => makeCertificate([]), /Name the address/);
  assert.throws(() => makeCertificate(['a b']), /Not a host name/);
});

test('another device can log in over HTTPS', async () => {
  const dir = await temp();
  const tls = path.join(dir, 'data', 'tls');
  const made = run('scripts/make-cert.ts', dir, { HRI_ALLOWED_HOSTS: HOST });
  assert.equal(made.status, 0, made.stderr);
  const ca = await readFile(path.join(tls, 'cert.pem'), 'utf8');
  assert.match(run('scripts/make-cert.ts', dir, { HRI_ALLOWED_HOSTS: HOST }).stdout, /is kept/);
  assert.equal(await readFile(path.join(tls, 'cert.pem'), 'utf8'), ca);
  const password = randomBytes(18).toString('base64url');
  const s = await startServer({ dir, settings: {}, env: { HRI_ALLOWED_HOSTS: HOST, HRI_TLS_CERT: path.join(tls, 'cert.pem'), HRI_TLS_KEY: path.join(tls, 'key.pem') } });
  const ask = (method: string, p: string, headers: Record<string, string> = {}, body = '') => new Promise<{ status: number; body: string; cookie?: string }>((done, fail) => {
    const q = https.request({ host: '127.0.0.1', servername: '', port: s.port, path: p, method, ca, agent: false, checkServerIdentity: (_h, c) => (c.subjectaltname === 'IP Address:' + HOST ? undefined : new Error('wrong name')), headers: { Host: HOST + ':7373', ...headers } }, (r) => {
      let text = '';
      r.on('data', (d) => { text += d; });
      r.on('end', () => done({ status: r.statusCode!, body: text, cookie: r.headers['set-cookie']?.[0] }));
    });
    q.on('error', fail);
    q.end(body);
  });
  const JSON_HEADERS = { 'Content-Type': 'application/json', 'X-HRI': '1' };
  try {
    assert.match(s.output(), /HamRadioIntel: https:/);
    assert.equal((await ask('GET', '/api/config')).status, 403, 'nobody else gets in before a password is set');
    assert.equal((await ask('GET', '/api/access', { Host: '127.0.0.1' })).status, 200, 'the health check');
    assert.equal(run('scripts/set-password.ts', dir, {}, password + '\n').status, 0);
    assert.equal((await ask('GET', '/api/config')).status, 401);
    const from = { ...JSON_HEADERS, Origin: 'https://' + HOST + ':7373' };
    const r = await ask('POST', '/api/login', from, JSON.stringify({ password }));
    assert.equal(r.status, 200, r.body);
    assert.match(r.cookie!, /^__Host-hri=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict/);
    const Cookie = r.cookie!.split(';')[0];
    assert.equal((await ask('GET', '/api/config', { Cookie })).status, 200);
    assert.equal((await ask('PUT', '/api/settings/aurora', { ...from, Cookie }, '{"kp":7}')).status, 200);
    assert.equal((await ask('PUT', '/api/settings/aurora', { ...from, Origin: 'http://' + HOST + ':7373', Cookie }, '{"kp":7}')).status, 403);
    assert.equal((await ask('GET', '/api/config', { Host: 'other.example', Cookie })).status, 403);
    await assert.rejects(s.raw('GET', 'access'), 'plain HTTP is not answered');
  } finally { await s.stop(); }
});

test('half a setting or an unreadable file stops the server', async () => {
  const dir = await temp();
  try {
    const cert = path.join(dir, 'cert.pem');
    await writeFile(cert, makeCertificate([HOST]).cert);
    for (const env of [{ HRI_TLS_CERT: cert }, { HRI_TLS_KEY: cert }, { HRI_TLS_CERT: cert, HRI_TLS_KEY: path.join(dir, 'missing.pem') }] as Record<string, string>[]) {
      const r = run('server/index.ts', dir, { HRI_PORT: '0', HRI_CONFIG: path.join(dir, 'none.json'), ...env });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /Could not start/);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
