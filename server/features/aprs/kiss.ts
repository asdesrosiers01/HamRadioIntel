// A local receiver that speaks KISS over TCP, such as Dire Wolf. Nothing is ever written to it, because what
// is sent on a KISS connection can be transmitted.
import net from 'node:net';
import { LINKS } from '../../../shared/features/aprs.ts';
import { supervise } from '../../core/supervise.ts';
import { KissFrames } from './ax25.ts';

export type KissOptions = {
  host: string; port: number;
  /** Gets each frame. Returns true if it was an APRS packet. */
  frame(f: Buffer): boolean;
  /** Time the link came up, or 0 when it is down. */
  up(at: number): void;
};
export function kissLink(o: KissOptions): () => void {
  return supervise({
    // A quiet channel is normal, so there is no limit on silence.
    name: LINKS.kiss, minMs: 5000, maxMs: 120000,
    open: (signal, api) => new Promise<void>((done, fail) => {
      const s = net.connect({ host: o.host, port: o.port });
      const frames = new KissFrames();
      let heard = false;
      let over = false;
      const end = (e?: Error) => {
        if (over) return;
        over = true;
        s.destroy();
        o.up(0);
        if (e) fail(e); else done();
      };
      signal.addEventListener('abort', () => end(), { once: true });
      s.setTimeout(20000, () => end(new Error('No answer from ' + o.host)));
      s.on('connect', () => {
        s.setTimeout(0);
        // Lets the system notice a computer that vanished. It carries no data.
        s.setKeepAlive(true, 60000);
        o.up(Date.now());
        api.up('Listening, nothing heard yet', 'listening');
      });
      s.on('error', (e: any) => end(new Error('Could not reach ' + o.host + ':' + o.port + ' (' + (e.code ?? e.message) + ')')));
      s.on('close', () => end());
      s.on('data', (d: Buffer) => {
        for (const f of frames.add(d)) try {
          if (!over && o.frame(f) && !heard) { heard = true; api.up('Hearing stations'); }
        } catch (e) { console.error('APRS frame not used:', e); }
      });
    }),
  });
}
