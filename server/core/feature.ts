// What a server feature is, and the host that runs them. A feature lives in server/features/<id>/.
import type { Express, Request, Response } from 'express';
import { SECTIONS } from '../../shared/features/index.ts';
import type { Rule } from '../../shared/notices.ts';
import { setLink, type LinkState } from './links.ts';
import { push } from './live.ts';
import { STALE_HEADER, collect, staleHeader } from './provenance.ts';

/** Throw this from a route to choose the status. The text is shown to the user. */
export class HttpError extends Error {
  status: number;
  constructor(status: number, text: string) { super(text); this.status = status; }
}
/** Return this from a route to send bytes instead of JSON. */
export class Raw {
  body: Buffer;
  headers: Record<string, string>;
  status: number;
  constructor(body: Buffer, headers: Record<string, string> = {}, status = 200) { this.body = body; this.headers = headers; this.status = status; }
}
type Handler = (req: Request) => unknown;
/**
 * Paths are under /api/. A route returns plain data, sent as JSON; a string is sent as JSON text already made, and Raw as it is.
 * X-HRI-Stale lists the sources of which an old copy was used, each with the time it was fetched.
 * On GET, null or undefined means 404. A thrown Error gives 502 on GET and 400 on POST and PUT.
 */
export type Routes = { get(path: string, fn: Handler): void; post(path: string, fn: Handler): void; put(path: string, fn: Handler): void };
export type Ctx = {
  /** Aborts when the feature stops or restarts. */
  signal: AbortSignal;
  /** Show a connection in the Radios tab. Ignored after the feature stops. */
  link(name: string, state: LinkState, detail?: string): void;
  /** Send an event to every open page. Ignored after the feature stops. */
  push(event: string, data: unknown): void;
};
export type ServerFeature = {
  id: string;
  /**
   * What start depends on: a section, such as 'aprs', or one field of it, such as 'aprs.host'. start runs again
   * when one of them changes. Name single fields if the feature holds a connection, so that a display limit
   * or an alert threshold does not reconnect it. Any other setting can be read with section() when needed.
   */
  sections: string[];
  /** Also start again when the callsign or location changes. */
  needs?: ('callsign' | 'location')[];
  /** Routes answer from the start. Until isConfigured() is true, station() is an example: never send it anywhere. */
  routes?(r: Routes): void;
  /** Called only once the owner has entered a station. Return a function that stops what was started. */
  start?(ctx: Ctx): void | (() => void);
  rules?: Rule[];
};

export function routesFor(app: Express): Routes {
  const add = (method: 'get' | 'post' | 'put') => (path: string, fn: Handler) => {
    app[method]('/api/' + path, async (req: Request, res: Response) => {
      try {
        const { value: v, stale } = await collect(() => fn(req));
        // Always sent. A browser that revalidates its copy would otherwise keep the header of an earlier reply.
        res.set(STALE_HEADER, staleHeader(stale));
        if (v === null || v === undefined) { if (method === 'get') res.status(404).json({ error: 'Not found' }); else res.json({ ok: true }); }
        else if (v instanceof Raw) res.status(v.status).set(v.headers).end(v.body);
        else if (typeof v === 'string') res.type('json').send(v);
        else res.json(v);
      } catch (e: any) {
        res.status(e instanceof HttpError ? e.status : method === 'get' ? 502 : 400).json({ error: e instanceof TypeError || e instanceof RangeError ? 'The data could not be read' : e?.message ?? String(e) });
      }
    });
  };
  return { get: add('get'), post: add('post'), put: add('put') };
}

const titleOf = (f: ServerFeature) => SECTIONS.find((s) => s.id === f.sections[0]?.split('.')[0])?.title ?? f.id;

/** ready: whether the station has been entered. Until then nothing starts, so no feature can use the example station. */
export function createHost(features: readonly ServerFeature[], ready: () => boolean = () => true) {
  const running = new Map<ServerFeature, () => void>();
  let on = false;
  const start = (f: ServerFeature) => {
    if (!f.start) return;
    const ctl = new AbortController();
    const names = new Set<string>();
    let stop: void | (() => void);
    const fail = (e: any) => { if (!ctl.signal.aborted) { names.add(titleOf(f)); setLink(titleOf(f), 'error', 'Could not start: ' + (e?.message ?? e)); } };
    running.set(f, () => {
      ctl.abort();
      try { stop?.(); } catch (e) { console.error(f.id + ' did not stop cleanly:', e); }
      for (const n of names) setLink(n, 'off');
    });
    try {
      stop = f.start({
        signal: ctl.signal,
        link: (name, state, detail) => { if (!ctl.signal.aborted) { names.add(name); setLink(name, state, detail); } },
        push: (event, data) => { if (!ctl.signal.aborted) push(event, data); },
      });
      // An async start is not part of the contract, but must not bring the server down either.
      if (typeof (stop as any)?.then === 'function') { (stop as any).then((s: any) => { if (typeof s === 'function') { if (ctl.signal.aborted) s(); else stop = s; } }, fail); stop = undefined; }
    } catch (e) { fail(e); }
  };
  const halt = (f: ServerFeature) => { const s = running.get(f); running.delete(f); s?.(); };
  return {
    mount(app: Express) {
      for (const f of features) try { f.routes?.(routesFor(app)); } catch (e) { console.error(f.id + ' routes failed:', e); }
    },
    start() { on = true; if (ready()) for (const f of features) start(f); },
    /** Restart only the features that use something in this set; see changes in server/config.ts. */
    changed(keys: ReadonlySet<string>) {
      if (!on || !ready()) return;
      for (const f of features) if (!running.has(f) || f.sections.some((s) => keys.has('section:' + s)) || f.needs?.some((n) => keys.has(n))) { halt(f); start(f); }
    },
    stop() { on = false; for (const f of features) halt(f); },
    rules: () => features.flatMap((f) => f.rules ?? []),
  };
}
