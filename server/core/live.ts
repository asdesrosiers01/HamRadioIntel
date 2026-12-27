// The live event stream that every open page listens to.
import { EventEmitter } from 'node:events';
import type { Express, Request, Response } from 'express';
import { pageClosed, pageOpened } from './exchange.ts';

export const live = new EventEmitter();
live.setMaxListeners(100);
/** Send an event to every open page. */
export const push = (event: string, data: unknown) => { live.emit('event', event, data); };

const MAX_STREAMS = 20;
const MAX_UNSENT = 1024 * 1024;
const BEAT = Number(process.env.HRI_HEARTBEAT_MS) || 25000;
let open = 0;
export function mountLive(app: Express, allowed: (req: Request) => boolean) {
  app.get('/api/live', (req: Request, res: Response) => {
    if (!allowed(req)) return void res.status(403).json({ error: 'Not allowed' });
    if (open >= MAX_STREAMS) return void res.status(503).json({ error: 'Too many pages are open' });
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }).flushHeaders();
    const write = (s: string) => {
      // A page that stopped reading would otherwise fill the memory of the server.
      if (res.writableLength > MAX_UNSENT) drop(); else res.write(s);
    };
    const send = (event: string, data: unknown) => write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
    live.on('event', send);
    const beat = setInterval(() => { if (allowed(req)) write(': ok\n\n'); else drop(); }, BEAT);
    open++;
    pageOpened();
    let done = false;
    const over = () => {
      if (done) return;
      done = true;
      open--;
      live.off('event', send);
      clearInterval(beat);
      pageClosed();
    };
    // A page that does not read can take long to close, and nothing may be written to it meanwhile.
    const drop = () => { over(); res.destroy(); };
    res.on('close', over);
    res.on('error', drop);
  });
}
