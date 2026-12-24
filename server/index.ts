import express, { type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { clearDerived, feedStatus, cached } from './cache.ts';
import { isConfigured, loadConfig, saveConfig, station } from './config.ts';
import * as space from './feeds/space.ts';
import * as spots from './feeds/spots.ts';
import * as world from './feeds/world.ts';
import * as sats from './feeds/sats.ts';
import * as prop from './propagation.ts';
import { coverage } from './coverage.ts';
import { addAdif, qsos } from './adif.ts';
import { equipment, live, restartEquipment, tune } from './equipment.ts';
import { ALL_BANDS } from '../shared/bands.ts';

const HOST = process.env.HRI_HOST ?? '127.0.0.1';
const PORT = Number(process.env.HRI_PORT ?? 7373);
const ALLOWED = new Set(['localhost', '127.0.0.1', '[::1]', ...(process.env.HRI_ALLOWED_HOSTS ?? '').split(',').filter(Boolean)]);

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  // This server holds a home location and can tune a radio, so refuse other sites: checking Host
  // stops DNS rebinding, checking Origin stops cross-site writes.
  const bare = (h: string) => h.replace(/:\d+$/, '').toLowerCase();
  if (!ALLOWED.has(bare(req.headers.host ?? ''))) return void res.status(403).json({ error: 'Host not allowed' });
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const o = req.headers.origin;
    if (o && !ALLOWED.has(bare(o.replace(/^https?:\/\//, '')))) return void res.status(403).json({ error: 'Origin not allowed' });
    if (!req.is('application/json')) return void res.status(415).json({ error: 'Send JSON' });
  }
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY' });
  next();
});
app.use(express.json({ limit: '40mb' }));

const get = (route: string, fn: (req: Request) => Promise<unknown>) => app.get('/api/' + route, async (req, res) => {
  try {
    const v = await fn(req);
    if (v === null || v === undefined) return void res.status(404).json({ error: 'Not found' });
    if (typeof v === 'string') res.type('json').send(v); else res.json(v);
  } catch (e: any) { res.status(502).json({ error: e.message }); }
});
const num = (v: unknown, d: number, lo: number, hi: number) => { const n = Number(v); return v !== undefined && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

get('config', async () => ({ station: station(), configured: isConfigured() }));
app.put('/api/config', async (req, res) => {
  try {
    const s = await saveConfig(req.body);
    clearDerived();
    restartEquipment();
    res.json({ station: s, configured: true });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});
get('status', async () => ({ feeds: feedStatus() }));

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
      { feed: 'NASA night lights', ttl: 90 * 86400, binary: true, timeout: 90000 });
    res.type('jpeg').set('Cache-Control', 'max-age=604800').send(Buffer.from(e.body, 'base64'));
  } catch (e: any) { res.status(502).json({ error: e.message }); }
});

get('log', qsos);
app.post('/api/log', async (req, res) => {
  if (typeof req.body?.adif !== 'string') return void res.status(400).json({ error: 'No ADIF text' });
  try { res.json(await addAdif(req.body.adif)); } catch (e: any) { res.status(500).json({ error: e.message }); }
});
get('equipment', async () => equipment);
app.post('/api/rig/tune', async (req, res) => {
  try { await tune(Number(req.body?.mhz), req.body?.mode ? String(req.body.mode) : undefined); res.json({ ok: true }); } catch (e: any) { res.status(409).json({ error: e.message }); }
});
app.get('/api/live', (req: Request, res: Response) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }).flushHeaders();
  const send = (event: string, data: unknown) => res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  live.on('event', send);
  const beat = setInterval(() => res.write(': ok\n\n'), 25000);
  req.on('close', () => { live.off('event', send); clearInterval(beat); });
});
app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found' }); });

const dist = path.resolve('dist');
if (existsSync(dist)) app.use(express.static(dist));

await loadConfig();
restartEquipment();
app.listen(PORT, HOST, (e?: Error) => {
  if (e) { console.error('Could not start: ' + e.message); process.exit(1); }
  console.log('HamRadioIntel: http://' + (HOST === '0.0.0.0' ? 'localhost' : HOST) + ':' + PORT + (existsSync(dist) ? '' : ' (API only; run npm run build for the map)'));
});
