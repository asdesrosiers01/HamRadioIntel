// Decides which requests are answered at all. Stub: it checks where a request comes from. The optional
// password login comes with the access feature. index.ts calls mountGuard before every route.
import type { Express, Request } from 'express';

const ALLOWED = new Set(['localhost', '127.0.0.1', '[::1]', ...(process.env.HRI_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)]);
const bare = (h: string) => h.replace(/:\d+$/, '').toLowerCase();
const hostAllowed = (req: Request) => ALLOWED.has(bare(req.headers.host ?? ''));

const originAllowed = (o: string) => ALLOWED.has(bare(o.replace(/^https?:\/\//, '')));
/**
 * Did a page of another site cause this request? It could not read the answer, but it could use up the live
 * streams or make this server send many requests. Browsers send Sec-Fetch-Site only over https or to this
 * computer; for other addresses Origin is all there is, and not every request has it.
 */
const foreign = (req: Request) => ['cross-site', 'same-site'].includes(String(req.headers['sec-fetch-site'])) || (!!req.headers.origin && !originAllowed(req.headers.origin));

/** Checked when a live stream opens and at each of its heartbeats. false closes it. */
export const streamAllowed = (req: Request): boolean => hostAllowed(req) && !foreign(req);

export function mountGuard(app: Express) {
  app.use((req, res, next) => {
    // This server holds a home location and can tune a radio, so refuse other sites: checking Host
    // stops DNS rebinding; checking Origin and the X-HRI header stops cross-site writes.
    if (!hostAllowed(req)) return void res.status(403).json({ error: 'Host not allowed' });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (foreign(req)) return void res.status(403).json({ error: 'Origin not allowed' });
      if (!req.is('application/json')) return void res.status(415).json({ error: 'Send JSON' });
      if (req.headers['x-hri'] !== '1') return void res.status(403).json({ error: 'This page is out of date. Reload it.' });
    }
    next();
  });
  // Pages and pictures may be linked from anywhere, data may not. Mounted on the path, so that it matches as the routes do.
  app.use('/api', (req, res, next) => { if (foreign(req)) res.status(403).json({ error: 'Requests from other sites are not allowed' }); else next(); });
}
