import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { clearDerived, feedStatus, cached, isJpeg, pruneCache } from './cache.ts';
import { changes, configWarnings, isConfigured, loadConfig, saveConfig, saveSection, section, station } from './config.ts';
import { bus, lastPageAt } from './core/exchange.ts';
import { HttpError, createHost, routesFor } from './core/feature.ts';
import { mountLive, push } from './core/live.ts';
import { mountGuard, streamAllowed } from './features/access/guard.ts';
import { FEATURES } from './features/index.ts';
import { BUILT_IN_RULES } from './notices/rules.ts';
import { createRunner } from './notices/runner.ts';
import * as space from './feeds/space.ts';
import * as spots from './feeds/spots.ts';
import * as world from './feeds/world.ts';
import * as sats from './feeds/sats.ts';
import * as prop from './propagation.ts';
import { coverage } from './coverage.ts';
import { addAdif, qsos } from './adif.ts';
import { equipment, restartEquipment, tune } from './equipment.ts';
import { ALL_BANDS } from '../shared/bands.ts';
import type { AlertSettings } from '../shared/builtin.ts';

const HOST = process.env.HRI_HOST ?? '127.0.0.1';
const PORT = Number(process.env.HRI_PORT ?? 7373);
/** Set both to answer over HTTPS. npm run make-cert makes the two files. */
const [CERT, KEY] = [process.env.HRI_TLS_CERT, process.env.HRI_TLS_KEY];
const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY' });
  next();
});
mountGuard(app);
app.use(express.json({ limit: '40mb' }));

const { get, post, put } = routesFor(app);
const num = (v: unknown, d: number, lo: number, hi: number) => { const n = Number(v); return v !== undefined && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

const config = () => ({ station: station(), configured: isConfigured(), warnings: configWarnings() });
get('config', config);
put('config', async (q) => { await saveConfig(q.body); return config(); });
put('settings/:section', async (q) => {
  if (!(await saveSection(String(q.params.section), q.body))) throw new HttpError(404, 'There is no settings section called ' + q.params.section);
  return config();
});
get('status', () => ({ feeds: feedStatus() }));

get('solar', space.solar);
get('soundings', space.soundings);
get('drap', space.drap);
get('aurora', async () => { const { at, ...g } = await space.aurora(); return { ...g, here: at(station().lat, station().lon) }; });
get('prop/grid', (q) => prop.grid(String(q.query.band ?? '20m')));
get('prop/outlook', prop.outlook);
get('prop/validate', prop.validate);
get('coverage', (q) => {
  const b = ALL_BANDS.find((x) => x.id === q.query.band && x.mhz > 100);
  return coverage(b?.mhz ?? 146, num(q.query.rx, 2, 1, 50));
});
get('ducting', world.ducting);

get('spots/wspr', (q) => (q.query.who === 'area' ? spots.wsprArea() : spots.wsprMine()));
get('spots/psk', (q) => spots.psk(q.query.who === 'area' ? 'area' : 'mine'));
get('spots/heat', (q) => spots.wsprHeat(q.query.band ? String(q.query.band) : undefined));
get('pota', spots.pota);
get('dx', spots.dx);
get('summits', spots.summits);
get('repeaters', async (q) => (q.query.km ? world.nearRepeaters(num(q.query.km, 100, 1, 500)) : world.repeaters()));
get('mesh', world.mesh);

get('sats/:group', (q) => sats.elements(String(q.params.group)));
get('transmitters', sats.transmitters);

get('gibs', world.gibs);
get('radar', world.radar);
get('alerts', world.nwsAlerts);
get('nhc', world.nhc);
get('quakes', world.quakes);
get('eonet', world.eonet);
get('gdacs', world.gdacs);
get('buoys', world.buoys);
get('fleet', world.fleet);
get('news', world.news);
get('aircraft', (q) => world.aircraft(num(q.query.lat, 0, -85, 85), num(q.query.lon, 0, -360, 360), num(q.query.nm, 100, 10, 250)));
get('air', (q) => world.airQuality(num(q.query.lat, 0, -85, 85), num(q.query.lon, 0, -360, 360)));
get('geo/:id', (q) => world.rawGeo(String(q.params.id)));
app.get('/api/night.jpg', async (_req, res) => {
  try {
    const e = await cached('https://gibs.earthdata.nasa.gov/wms/epsg3857/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=VIIRS_Black_Marble&STYLES=&FORMAT=image/jpeg&CRS=EPSG:3857&BBOX=-20037508.34,-20037508.34,20037508.34,20037508.34&WIDTH=2048&HEIGHT=2048',
      { feed: 'NASA night lights', ttl: 90 * 86400, binary: true, timeout: 90000, check: isJpeg });
    res.type('jpeg').set('Cache-Control', 'max-age=604800').send(Buffer.from(e.body, 'base64'));
  } catch (e: any) { res.status(502).json({ error: e.message }); }
});

get('log', qsos);
post('log', (q) => {
  if (typeof q.body?.adif !== 'string') throw new Error('No ADIF text');
  return addAdif(q.body.adif);
});
get('equipment', () => equipment);
post('rig/tune', async (q) => {
  const { mhz, mode, info } = q.body ?? {};
  try { return { ok: true, note: await tune(Number(mhz), mode ? String(mode) : undefined, info ? String(info).slice(0, 200) : undefined) }; } catch (e: any) { throw new HttpError(409, e.message); }
});

const host = createHost(FEATURES, isConfigured);
const notices = createRunner({
  rules: [...BUILT_IN_RULES, ...host.rules()], settings: () => section<AlertSettings>('alerts'), lastPageAt, push,
  notReady: () => (isConfigured() ? null : 'Enter your station under Setup first'),
});
get('notices', () => notices.status());
post('notices/mute', async (q) => {
  const { kind, until } = q.body ?? {};
  if (!Number.isFinite(until)) throw new Error('Say until when');
  if (!(await notices.mute(String(kind), until))) throw new HttpError(404, 'There is no such alert');
  return notices.status();
});
post('notices/test', () => { notices.test(); });
post('notices/:id/dismiss', async (q) => {
  if (!(await notices.dismiss(String(q.params.id)))) throw new HttpError(404, 'That alert has ended');
  return notices.status();
});
host.mount(app);
mountLive(app, streamAllowed);
app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found' }); });
// Bad JSON and the like: a short answer, never a stack trace.
app.use('/api', (e: any, _req: Request, res: Response, _next: NextFunction) => { res.status(e.status ?? 500).json({ error: e.status ? e.message : 'Something went wrong' }); });

const dist = path.resolve(process.env.HRI_DIST ?? 'dist');
if (existsSync(dist)) app.use(express.static(dist));

await loadConfig();
changes.on('change', (keys: Set<string>) => {
  const has = (...k: string[]) => k.some((x) => keys.has(x));
  if (has('location', 'radios', 'antennas')) clearDerived();
  restartEquipment(keys);
  host.changed(keys);
  void notices.changed(has('location'));
  // Other open pages read the settings again.
  push('config', {});
});
bus.on('page', () => { void notices.tick(); });

// Listen first: a second copy must stop here, before it opens a radio that the first one is using.
const started = (e?: Error) => {
  if (e) { console.error('Could not start: ' + e.message); process.exit(1); }
  const port = (server.address() as AddressInfo).port;
  console.log('HamRadioIntel: ' + (CERT ? 'https' : 'http') + '://' + (HOST === '0.0.0.0' ? 'localhost' : HOST) + ':' + port + (existsSync(dist) ? '' : ' (API only; run npm run build for the map)'));
  restartEquipment();
  host.start();
  void notices.start();
  void pruneCache();
  setInterval(() => { void pruneCache(); }, 86400000).unref();
};
function listen() {
  if (!CERT && !KEY) return app.listen(PORT, HOST, started);
  // Never fall back to plain HTTP: the password would cross the network unprotected.
  if (!CERT || !KEY) throw new Error('set both HRI_TLS_CERT and HRI_TLS_KEY, or neither');
  return https.createServer({ cert: readFileSync(CERT), key: readFileSync(KEY) }, app).once('error', started).listen(PORT, HOST, () => started());
}
let server: ReturnType<typeof listen>;
try { server = listen(); } catch (e: any) { started(e); throw e; }
