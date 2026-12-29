// A network for tests: node --import ./test/fake-net.ts
// fetch answers from a list of fixtures, and any socket to another computer throws. Loopback works.
//   HRI_TEST_FIXTURES  JSON file: [{ match, status?, type?, headers?, body?, bodyBase64? }]. The first whose
//                      match is part of the address answers. body may be text or data. Read again on each
//                      request, so a test can change it. "down": true makes the request fail, and "delayMs" makes it slow.
//   HRI_TEST_REQUESTS  file that receives every address asked for, one per line. Blocked sockets are
//                      written as "BLOCKED host:port".
import dgram from 'node:dgram';
import dns from 'node:dns';
import { appendFileSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

type Fixture = { match: string; status?: number; type?: string; headers?: Record<string, string>; body?: unknown; bodyBase64?: string; down?: boolean; delayMs?: number };
const local = (h: string) => /^(localhost|127(\.\d+){3}|\[?::1\]?|\[?::ffff:127(\.\d+){3}\]?)$/i.test(h);
const note = (line: string) => { if (process.env.HRI_TEST_REQUESTS) appendFileSync(process.env.HRI_TEST_REQUESTS, line + '\n'); };
const refuse = (host: string, port?: unknown): never => {
  note('BLOCKED ' + host + ':' + (port ?? ''));
  throw new Error('Tests may not connect to ' + host);
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (input: any, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input.url ?? String(input);
  if (local(new URL(url).hostname)) return realFetch(input, init);
  note(url);
  init?.signal?.throwIfAborted();
  const list: Fixture[] = process.env.HRI_TEST_FIXTURES ? JSON.parse(readFileSync(process.env.HRI_TEST_FIXTURES, 'utf8')) : [];
  const f = list.find((x) => url.includes(x.match));
  if (f?.delayMs) await new Promise((r) => setTimeout(r, f.delayMs));
  if (!f || f.down) throw new TypeError('fetch failed: ' + (f ? 'down' : 'no fixture'));
  const status = f.status ?? 200;
  const data = f.bodyBase64 !== undefined ? Buffer.from(f.bodyBase64, 'base64') : typeof f.body === 'string' ? f.body : f.body === undefined ? '' : JSON.stringify(f.body);
  const type = f.type ?? (typeof f.body === 'object' ? 'application/json' : 'text/plain');
  return new Response([101, 204, 205, 304].includes(status) ? null : data, { status, headers: { 'content-type': type, ...f.headers } });
};

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (this: net.Socket, ...args: any[]) {
  // net.connect passes [options, callback]; callers pass options, or port and host, or a pipe name.
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const o = typeof first === 'object' && first ? first : typeof first === 'number' || /^\d+$/.test(String(first)) ? { port: first, host: typeof args[1] === 'string' ? args[1] : undefined } : { path: first };
  if (!o.path && o.host && !local(o.host)) refuse(o.host, o.port);
  return (connect as any).apply(this, args);
} as any;

const send = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function (this: dgram.Socket, ...args: any[]) {
  // The address, if any, is the last text argument. The message itself can also be text.
  const host = args.slice(1).filter((a) => typeof a === 'string').pop();
  if (host && !local(host)) refuse(host, 'udp');
  return (send as any).apply(this, args);
} as any;

const lookup = dns.lookup;
(dns as any).lookup = Object.assign((host: string, ...rest: any[]) => { if (host && !local(host) && !net.isIP(host)) refuse(host, 'dns'); return (lookup as any)(host, ...rest); }, lookup);
const lookupLater = dns.promises.lookup;
(dns.promises as any).lookup = async (host: string, ...rest: any[]) => { if (host && !local(host) && !net.isIP(host)) refuse(host, 'dns'); return (lookupLater as any)(host, ...rest); };
syncBuiltinESMExports();
