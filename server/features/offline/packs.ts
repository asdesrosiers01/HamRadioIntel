// Saved map areas: the download from OpenFreeMap, and the files in data/offline/<id>/.
// Its terms (https://openfreemap.org/tos/, 19 December 2026) allow offline downloads if each is started by the
// user, has at most 3,000 tiles and 50 MB, uses at most 4 requests at a time and names the app. Nothing else
// in the program may fetch tiles.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { DATA_DIR, USER_AGENT, atomicWrite, parseJson } from '../../cache.ts';
import { HttpError } from '../../core/feature.ts';
import { net } from '../../core/net.ts';
import { MAX_PACKS, type Job, type Pack } from '../../../shared/features/offline.ts';
import { MIN_ZOOM, RADII, countOf, covers, planOf, tilesOf, type Range } from '../../../shared/tiles.ts';

const HOST = 'https://tiles.openfreemap.org/';
const WORKERS = 4;
const MAX_REQUESTS = 2990;
const MAX_BYTES = 45_000_000;
/** A zoom that would end above this by its own average is not finished, so its bytes are not wasted. */
const HOPELESS = 56_000_000;
const MAX_TILE = 5_000_000;
/** Below this an area shows no more than the built-in map. */
const USEFUL_ZOOM = 8;
const ID = /^[0-9a-f]{8}$/;
const zip = promisify(gzip);
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Ends the download. What was saved before it can still be kept. */
class Ended extends Error {}
/** The byte or tile limit was reached, which is not a fault. */
class Limit extends Error {}
/** A fault worth another try. */
class Again extends Error {}

function checked(q: any): { name: string; lat: number; lon: number; radiusKm: number } {
  const name = typeof q?.name === 'string' ? q.name.trim() : '';
  if (!name || name.length > 40 || /\p{C}/u.test(name)) throw new HttpError(400, 'Give the area a name of 1 to 40 characters');
  const { lat, lon, radiusKm } = q;
  if (typeof lat !== 'number' || !(Math.abs(lat) <= 80)) throw new HttpError(400, 'The latitude must be from -80 to 80');
  if (typeof lon !== 'number' || !(Math.abs(lon) <= 180)) throw new HttpError(400, 'The longitude must be from -180 to 180');
  if (!RADII.includes(radiusKm)) throw new HttpError(400, 'The radius must be ' + RADII.join(', ') + ' km');
  return { name, lat, lon, radiusKm };
}
function readPack(id: string, body: string): Pack {
  const p = parseJson<Pack>(body);
  checked(p);
  if (p.id !== id || ![p.maxZoom, p.planZoom, p.tiles, p.bytes, p.savedAt].every(Number.isFinite)) throw new Error('Not a saved area');
  return p;
}

/** pause is replaced in tests. */
export function createPacks({ dir = path.join(DATA_DIR, 'offline'), changed = () => {}, pause = wait }: { dir?: string; changed?: () => void; pause?: (ms: number) => Promise<void> } = {}) {
  let packs: Pack[] = [];
  let job: Job | null = null;
  let ctl: AbortController | null = null;
  let running: Promise<void> = Promise.resolve();
  const folder = (id: string) => path.join(dir, id);
  const remove = (id: string) => rm(folder(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

  /** Reads the list once. Folders without pack.json are downloads that were cut off. */
  let ready: Promise<void> | null = null;
  const load = () => (ready ??= (async () => {
    for (const id of await readdir(dir).catch(() => [] as string[])) {
      if (!ID.test(id)) continue;
      const body = await readFile(path.join(folder(id), 'pack.json'), 'utf8').catch((e) => (e.code === 'ENOENT' ? null : ''));
      if (body === null) await remove(id).catch(() => {});
      else try { packs.push(readPack(id, body)); } catch { console.error('The saved map area ' + id + ' is damaged and is not used'); }
    }
    packs.sort((a, b) => a.savedAt - b.savedAt);
  })());

  let told = 0;
  /** At most once a second, except for the end. */
  const progress = (now = false) => { if (!now && Date.now() - told < 1000) return; told = Date.now(); changed(); };

  async function download(j: Job, area: ReturnType<typeof checked>, old: Pack | undefined, stop: AbortSignal) {
    const id = randomBytes(4).toString('hex');
    const plan = planOf(area);
    let requests = 0;
    /** Set once a pause was asked for. Replies to requests sent before it do not count as a second one. */
    let paused: Promise<void> | null = null;
    /** One request inside every limit. null means that the map has nothing there. */
    const ask = async (url: string): Promise<{ body: Buffer; type: string; sent: number } | null> => {
      const waited = paused;
      await waited;
      if (stop.aborted) throw new Ended('Cancelled');
      if (requests >= MAX_REQUESTS || j.bytes >= MAX_BYTES) throw new Limit();
      requests++;
      const r = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.any([stop, AbortSignal.timeout(30000)]) })
        .catch((e) => { if (!stop.aborted) net.seen(url, false, e); throw new Again(e?.message ?? String(e)); });
      net.seen(url, true);
      if (r.status === 429) {
        const s = Number(r.headers.get('retry-after') ?? NaN);
        if (waited || !(s <= 60)) throw new Ended('OpenFreeMap asked for a pause. Try again later.');
        paused ??= pause(s * 1000);
        throw new Again('HTTP 429');
      }
      if (r.status === 403) throw new Ended('OpenFreeMap refused the download (HTTP 403)');
      const size = Number(r.headers.get('content-length') ?? NaN);
      const body = Buffer.from(await r.arrayBuffer().catch((e) => { throw new Again(e?.message ?? String(e)); }));
      // Node unpacks the reply but leaves the length that was sent.
      const sent = Number.isFinite(size) ? size : body.length;
      j.bytes += sent;
      if (r.status === 404 || r.status === 204) return null;
      if (!r.ok) throw new Again('HTTP ' + r.status);
      if (body.length > MAX_TILE) throw new Again('A tile was too large');
      return { body, type: r.headers.get('content-type') ?? '', sent };
    };
    const keenly = async <T,>(what: () => Promise<T>): Promise<T> => {
      for (const ms of [2000, 10000]) try { return await what(); } catch (e) { if (!(e instanceof Again) || stop.aborted) throw e; await pause(ms); }
      return what();
    };

    let maxZoom = 0;
    let tiles = 0;
    let filled = false;
    let end: unknown = null;
    let version = '';
    try {
      const about = await keenly(async () => {
        const r = await ask(HOST + 'planet');
        try { return parseJson(r!.body.toString('utf8'))?.tiles?.[0]; } catch { return ''; }
      });
      if (typeof about !== 'string' || !about.startsWith(HOST) || !['{z}', '{x}', '{y}'].every((k) => about.includes(k))) throw new Ended('OpenFreeMap did not say where its tiles are');
      version = /\/planet\/([\w-]{1,40})\//.exec(about)?.[1] ?? '';
      const zoom = async (r: Range) => {
        j.zoom = r.z;
        const count = countOf(r);
        let own = 0;
        const queue = tilesOf(r);
        let done = 0;
        let fault: unknown = null;
        await mkdir(path.join(folder(id), String(r.z)), { recursive: true });
        const work = async () => {
          for (let t = queue.shift(); t && !fault; t = queue.shift()) try {
            const { x, y } = t;
            const got = await keenly(async () => {
              const a = await ask(about.replace('{z}', String(r.z)).replace('{x}', String(x)).replace('{y}', String(y)));
              if (a && !/^application\/(vnd\.mapbox-vector-tile|x-protobuf)\b/.test(a.type)) throw new Again('OpenFreeMap sent something that is not a map tile');
              return a;
            });
            await writeFile(path.join(folder(id), String(r.z), x + '-' + y + '.gz'), got?.body.length ? await zip(got.body) : '');
            // Together, because the other workers are between these steps.
            if (got) { filled = true; own += got.sent; }
            done++;
            tiles++;
            j.done++;
            progress();
            if (done >= 40 && done >= count / 10 && j.bytes + (own / done) * (count - done) > HOPELESS) throw new Limit();
          } catch (e) { fault ??= e; }
        };
        await Promise.all(Array.from({ length: WORKERS }, work));
        // A limit that was met by the last tile takes nothing away.
        if (done < count) { tiles -= done; throw fault; }
        if (!filled) throw new Ended('OpenFreeMap has no map for this area');
        maxZoom = r.z;
      };
      for (const r of plan.ranges) await zoom(r);
    } catch (e) { end = e; }

    const cancelled = stop.aborted;
    // Anything but a limit or a fault of the network, such as a full disk, makes the files doubtful.
    const sound = !end || end instanceof Limit || end instanceof Ended || end instanceof Again;
    const why = end instanceof Limit || !end ? '' : (end as Error).message;
    try {
      if (cancelled) throw new Error('Cancelled');
      if (!sound) throw end;
      if (maxZoom < USEFUL_ZOOM) throw new Error(why || 'The map of this area is too large to save. Try a smaller radius.');
      if (old && maxZoom < old.maxZoom) throw new Error('The new copy had less detail, so the old one was kept.' + (why ? ' ' + why : ''));
      if (maxZoom < plan.planZoom) await rm(path.join(folder(id), String(maxZoom + 1)), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      const pack: Pack = { id, name: area.name, ...plan.area, maxZoom, planZoom: plan.planZoom, version, tiles, bytes: j.bytes, savedAt: Date.now() };
      await atomicWrite(path.join(folder(id), 'pack.json'), JSON.stringify(pack));
      packs = [...packs.filter((p) => p.id !== old?.id), pack];
      if (old) await remove(old.id).catch(() => {});
      if (maxZoom < plan.planZoom) j.note = why ? 'Saved with less detail, because the download stopped: ' + why : 'Saved with less detail, because this area is dense. Try a smaller radius for streets.';
      j.state = 'done';
    } catch (e: any) {
      await remove(id).catch(() => {});
      j.state = 'failed';
      j.error = e?.code === 'ENOSPC' ? 'The disk is full' : e?.message ?? String(e);
    }
  }

  return {
    load,
    packs: () => packs,
    job: () => job,
    /** Resolves when the present download has ended. */
    idle: () => running,
    /** Starts a download, for a new area or in place of one already saved. */
    async start(q: any): Promise<void> {
      await load();
      const old = q?.replace === undefined ? undefined : packs.find((p) => p.id === q.replace);
      if (q?.replace !== undefined && !old) throw new HttpError(404, 'That area is not saved');
      const area = checked(old ?? q);
      if (job?.state === 'running') throw new HttpError(409, 'Another area is being saved');
      if (!old && packs.length >= MAX_PACKS) throw new HttpError(409, 'You can save ' + MAX_PACKS + ' areas. Delete one first.');
      const j: Job = job = { name: area.name, state: 'running', done: 0, planned: planOf(area).total, bytes: 0, zoom: 0 };
      ctl = new AbortController();
      running = download(j, area, old, ctl.signal).then(() => progress(true));
      progress(true);
    },
    async cancel(): Promise<void> {
      if (job?.state !== 'running') throw new HttpError(409, 'Nothing is being saved');
      ctl!.abort();
      await running;
      job = null;
      progress(true);
    },
    async remove(id: string): Promise<void> {
      await load();
      if (!packs.some((p) => p.id === id)) throw new HttpError(404, 'That area is not saved');
      packs = packs.filter((p) => p.id !== id);
      if (job?.state !== 'running') job = null;
      // Without this file the rest is cleared away at the next start, should some of it be in use now.
      await rm(path.join(folder(id), 'pack.json'), { force: true, maxRetries: 5, retryDelay: 200 });
      await remove(id).catch(() => {});
      progress(true);
    },
    /** The gzipped tile, an empty buffer where the map has nothing, or null when it is not saved. */
    async tile(id: string, z: string, x: string, y: string): Promise<Buffer | null> {
      await load();
      const p = packs.find((k) => k.id === id);
      if (!p || ![z, x, y].every((v) => /^\d{1,5}$/.test(v)) || Number(z) < MIN_ZOOM || Number(z) > p.maxZoom || !covers(p, Number(z), Number(x), Number(y))) return null;
      return readFile(path.join(folder(id), String(Number(z)), Number(x) + '-' + Number(y) + '.gz')).catch(() => null);
    },
  };
}
