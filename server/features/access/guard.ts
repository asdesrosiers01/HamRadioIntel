// Decides which requests are answered at all: where they come from, and whether they are logged in.
// index.ts calls mountGuard before the JSON parser and every route.
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import net from 'node:net';
import type { TLSSocket } from 'node:tls';
import { section } from '../../config.ts';
import type { Settings } from '../../../shared/features/access.ts';
import { FAILURES_FILE, passwordMatches, readPassword, type PasswordState } from './password.ts';
import { oneAtATime, sessions, Throttle } from './sessions.ts';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const ALLOWED = new Set([...LOOPBACK, ...(process.env.HRI_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)]);
const hostOf = (req: Request) => (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
const last = (v: unknown) => String(v ?? '').split(',').at(-1)!.trim();

/** The other end is a program on this computer. That can be a proxy such as Tailscale Serve, so it proves nothing more. */
const fromHere = (req: Request) => /^(::ffff:)?127\.|^::1$/.test(req.socket.remoteAddress ?? '');
/** Either this server holds the certificate itself, or a proxy on this computer says that it does. */
const overHttps = (req: Request) => (req.socket as TLSSocket).encrypted === true || (fromHere(req) && last(req.headers['x-forwarded-proto']).toLowerCase() === 'https');
const passedOn = (req: Request) => Object.keys(req.headers).some((h) => h === 'forwarded' || h.startsWith('x-forwarded-') || h.startsWith('tailscale-'));
/** A page on this computer, not passed on by a proxy that says so. */
const local = (req: Request) => fromHere(req) && LOOPBACK.has(hostOf(req)) && !passedOn(req);
/** The address of one browser. The last one is what the proxy on this computer added itself. */
const clientOf = (req: Request) => {
  const said = fromHere(req) ? last(req.headers['x-forwarded-for']) : '';
  return net.isIP(said) ? said : req.socket.remoteAddress ?? '';
};
const isWrite = (req: Request) => req.method !== 'GET' && req.method !== 'HEAD';

/** Does Origin name exactly this server: scheme, host and port? */
function sameOrigin(req: Request): boolean {
  try { return new URL((overHttps(req) ? 'https://' : 'http://') + req.headers.host).origin === req.headers.origin; } catch { return false; }
}
/**
 * Did a page of another site cause this request? Sec-Fetch-Site goes first, because the development server
 * changes Host, so that Origin does not match it. Browsers leave it out for addresses without https; then
 * Origin decides. A request with neither does not come from a page, or is a read that carries no login.
 */
const foreign = (req: Request) => {
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined) return site !== 'same-origin' && (site !== 'none' || isWrite(req));
  return req.headers.origin !== undefined && !sameOrigin(req);
};

let seen: PasswordState | null = null;
let throttle: Throttle | null = null;
/** The password as it is now. A new or removed one ends every session. */
function password(): PasswordState {
  const p = readPassword();
  // A file that cannot be read for a moment locks the server, but does not log anyone out.
  if (p.kind === 'damaged' || p === seen) return p;
  sessions.endAll();
  seen = p;
  throttle = p.kind === 'set' ? new Throttle(FAILURES_FILE, p.record.setAt) : null;
  return p;
}

const cookieName = (req: Request) => (overHttps(req) ? '__Host-hri' : 'hri-local');
/** Another program on this computer can add a cookie of the same name, so there can be several. */
const tokens = (req: Request) => {
  const start = cookieName(req) + '=';
  return (req.headers.cookie ?? '').split(';').map((c) => c.trim()).filter((c) => c.startsWith(start)).map((c) => c.slice(start.length));
};
const setCookie = (req: Request, res: Response, value: string, seconds: number) =>
  res.append('Set-Cookie', cookieName(req) + '=' + value + '; Path=/; ' + (overHttps(req) ? 'Secure; ' : '') + 'HttpOnly; SameSite=Strict; Max-Age=' + seconds);
const loggedIn = (req: Request, use = true) => tokens(req).some((t) => sessions.valid(t, use));

const FUNNEL = 'This program must not be open to the Internet. Turn Tailscale Funnel off.';
const NO_PASSWORD = 'Set a password on the server first: npm run set-password';
const DAMAGED = 'The password file is damaged. Run npm run set-password on the server.';
const LOCKED = 'Login is locked after too many wrong passwords. Run npm run set-password on the server.';
const CHANGED = 'The password was changed just now. Try again.';

/** Checked when a live stream opens and at each of its heartbeats. false closes it. */
export function streamAllowed(req: Request): boolean {
  if (req.headers['tailscale-funnel-request'] !== undefined || !ALLOWED.has(hostOf(req)) || foreign(req)) return false;
  const p = password();
  return p.kind === 'none' ? local(req) : p.kind === 'set' && loggedIn(req, false);
}

const checking = oneAtATime(3);
const refuse = (res: Response, status: number, error: string, waitMs = 0) => {
  if (waitMs) res.set('Retry-After', String(Math.ceil(waitMs / 1000)));
  res.status(status).json({ error });
};
async function login(req: Request, res: Response) {
  const text = req.body?.password;
  if (typeof text !== 'string') return refuse(res, 400, 'Enter the password.');
  const client = clientOf(req);
  /** Answers a login that may not be tried now. */
  const stopped = (): boolean => {
    const p = password();
    if (p.kind === 'none') refuse(res, 409, 'No password is set.');
    else if (p.kind === 'damaged') refuse(res, 503, DAMAGED);
    else if (throttle!.locked) refuse(res, 403, LOCKED);
    else {
      const wait = throttle!.wait(client);
      if (!wait) return false;
      refuse(res, 429, 'Too many wrong passwords. Wait before you try again.', wait);
    }
    return true;
  };
  if (stopped()) return;
  const job = checking(async () => {
    // Things may have changed while this one waited, and nobody may be waiting for the answer any more.
    if (res.destroyed || stopped()) return;
    const [p, counts] = [password(), throttle!];
    if (p.kind !== 'set') return refuse(res, 503, DAMAGED);
    const right = await passwordMatches(text, p.record);
    if (password() !== p) return refuse(res, 409, CHANGED);
    if (!right) {
      await counts.failed(client);
      return refuse(res, 401, 'That password is not right.', counts.wait(client));
    }
    await counts.succeeded(client);
    if (password() !== p) return refuse(res, 409, CHANGED);
    for (const t of tokens(req)) sessions.end(t);
    setCookie(req, res, sessions.create(), Math.round(section<Settings>('access').sessionDays * 86400));
    res.json({ ok: true });
  });
  if (!job) return refuse(res, 429, 'The server is busy with other logins. Try again soon.', 5000);
  await job;
}

export function mountGuard(app: Express) {
  app.use((req, res, next) => {
    const deny = (status: number, error: string) => { if (/^\/api(\/|$)/i.test(req.path)) refuse(res, status, error); else res.status(status).type('text').send(error); };
    if (req.headers['tailscale-funnel-request'] !== undefined) return deny(403, FUNNEL);
    // This server holds a home location and can tune a radio, so refuse other sites: checking Host
    // stops DNS rebinding; checking Origin and the X-HRI header stops cross-site writes.
    if (!ALLOWED.has(hostOf(req))) return deny(403, 'Host not allowed');
    if (password().kind === 'none' && !local(req)) return deny(403, NO_PASSWORD);
    if (isWrite(req)) {
      if (!req.is('application/json')) return deny(415, 'Send JSON');
      if (req.headers['x-hri'] !== '1') return deny(403, 'This page is out of date. Reload it.');
      if (foreign(req)) return deny(403, 'Origin not allowed');
    }
    next();
  });
  // Pages and pictures may be linked from anywhere, data may not. Mounted on the path, so that it matches as the routes do.
  app.use('/api', (req, res, next) => {
    if (foreign(req)) return refuse(res, 403, 'Requests from other sites are not allowed');
    const { kind } = password();
    if (kind !== 'none') res.set('Cache-Control', 'no-store');
    if (kind === 'damaged') return refuse(res, 503, DAMAGED);
    next();
  });

  // These three answer without a login, so they come before the check for one.
  app.get('/api/access', (req, res) => { const required = password().kind !== 'none'; res.json({ required, loggedIn: required && loggedIn(req) }); });
  app.post('/api/login',
    (req: Request, res: Response, next: NextFunction) => { if (overHttps(req) || (fromHere(req) && LOOPBACK.has(hostOf(req)))) next(); else refuse(res, 403, 'Use HTTPS, for example through Tailscale Serve.'); },
    express.json({ limit: 2048 }),
    // The message of a JSON error quotes the text, which can hold the password.
    (e: any, _req: Request, res: Response, _next: NextFunction) => refuse(res, e?.status ?? 400, e?.status === 413 ? 'That is too long.' : 'The login could not be read.'),
    (req: Request, res: Response) => login(req, res).catch(() => { if (!res.headersSent) refuse(res, 503, 'The server could not check the password. Try again.'); }));
  app.post('/api/logout', (req, res) => {
    for (const t of tokens(req)) sessions.end(t);
    setCookie(req, res, '', 0);
    res.json({ ok: true });
  });

  app.use('/api', (req, res, next) => { if (password().kind === 'none' || loggedIn(req)) next(); else refuse(res, 401, 'Log in first.'); });
}
