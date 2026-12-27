// APRS-IS, receive only. The socket never leaves internetLink(), and one line is all that is ever written to it.
import net from 'node:net';
import { LINKS } from '../../../shared/features/aprs.ts';
import { Blocked, supervise } from '../../core/supervise.ts';

const MAX_LINE = 512;

/** Splits bytes into lines without their line end. A line that is too long is left out. */
export class Lines {
  private rest = Buffer.alloc(0);
  private skip = false;
  add(d: Buffer): Buffer[] {
    const out: Buffer[] = [];
    for (let from = 0; ;) {
      const i = d.indexOf(10, from);
      const part = d.subarray(from, i < 0 ? d.length : i + 1);
      if (this.skip || this.rest.length + part.length > MAX_LINE) { this.skip = true; this.rest = Buffer.alloc(0); }
      else this.rest = Buffer.concat([this.rest, part]);
      if (i < 0) return out;
      const n = this.rest.length;
      if (!this.skip) out.push(this.rest.subarray(0, n > 1 && this.rest[n - 2] === 13 ? n - 2 : n - 1));
      this.rest = Buffer.alloc(0);
      this.skip = false;
      from = i + 1;
    }
  }
}

/** The name to log in with, or why it cannot be used. */
export function loginCall(callsign: string, ssid: string): { call: string } | { error: string } {
  const own = callsign.trim().toUpperCase();
  const call = ssid ? own + '-' + ssid : own;
  if (/^(N0CALL|NOCALL|SERVER)/.test(own)) return { error: own + ' is not a real callsign. Enter your own under Setup' };
  if (own.includes('/')) return { error: 'APRS does not accept a callsign with /' };
  if (own.length < 3) return { error: 'The callsign is too short for APRS' };
  if (/^0+$/.test(ssid)) return { error: 'SSID 0 is not allowed. Leave it empty instead' };
  if (call.length > 9) return { error: call + ' is longer than the 9 characters that APRS allows' };
  if (/^[0-9A-F]{8}$/.test(call)) return { error: 'APRS servers do not accept ' + call + ' because it looks like a number' };
  if (!/^[A-Z0-9]+(-[A-Z0-9]{1,2})?$/.test(call)) return { error: 'APRS does not accept the callsign ' + call };
  return { call };
}

export type InternetOptions = {
  server: string; port: number; callsign: string; ssid: string; radiusKm: number;
  /** Already rounded; see publicLocation(). */
  at: { lat: number; lon: number };
  line(l: Buffer): void;
  /** Time the link came up, or 0 when it is down. */
  up(at: number): void;
};
export const loginLine = (call: string, o: Pick<InternetOptions, 'at' | 'radiusKm'>) =>
  'user ' + call + ' pass -1 vers HamRadioIntel 0.2 filter r/' + o.at.lat.toFixed(1) + '/' + o.at.lon.toFixed(1) + '/' + Math.round(o.radiusKm) + '\r\n';

const REFUSED = /not allowed|not permitted|invalid|reject|denied|banned|bad (user|call|login)/i;

export function internetLink(o: InternetOptions): () => void {
  return supervise({
    name: LINKS.internet, minMs: 10000, maxMs: 600000, silenceMs: 90000,
    open: (signal, api) => new Promise<void>((done, fail) => {
      const who = loginCall(o.callsign, o.ssid);
      if ('error' in who) throw new Blocked(who.error);
      const s = net.connect({ host: o.server, port: o.port });
      const lines = new Lines();
      let step: 'greeting' | 'reply' | 'open' | 'over' = 'greeting';
      // Also limits the time to connect and to greet.
      api.alive();
      const end = (e?: Error) => {
        if (step === 'over') return;
        step = 'over';
        s.destroy();
        o.up(0);
        if (e) fail(e); else done();
      };
      signal.addEventListener('abort', () => end(), { once: true });
      s.on('error', (e: any) => end(new Error('Could not reach ' + o.server + ' (' + (e.code ?? e.message) + ')')));
      s.on('close', () => end());
      const take = (l: Buffer) => {
        api.alive();
        if (l[0] !== 35) { if (step === 'open') o.line(l); return; }
        if (step === 'open') return; // a keepalive
        const said = l.toString('latin1').slice(1).replace(/[^ -~]/g, '').trim().slice(0, 200);
        if (step === 'reply' && /^logresp\b/i.test(said)) {
          step = 'open';
          o.up(Date.now());
          const name = /server\s+([\w-]+)/i.exec(said)?.[1];
          api.up(who.call + (name ? ' at ' + name : '') + ', receive only');
        } else if (REFUSED.test(said)) end(new Blocked('The server refused the login: ' + said));
        else if (step === 'greeting') { step = 'reply'; s.write(loginLine(who.call, o)); }
      };
      s.on('data', (d: Buffer) => {
        for (const l of lines.add(d)) {
          if (step === 'over') return;
          try { take(l); } catch (e) { console.error('APRS line not used:', e); }
        }
      });
    }),
  });
}
