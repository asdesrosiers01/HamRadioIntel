// The HF radio through Hamlib rigctld. It may set frequency and mode when the station owner turns on
// allowTune. Nothing here can key a transmitter.
import net from 'node:net';
import { CHOOSE_CLASS, planTune } from '../../shared/privileges.ts';
import type { Settings } from '../../shared/features/privileges.ts';
import { section, station } from '../config.ts';
import { equipment, set } from './state.ts';

/**
 * The only commands that can reach the radio: read frequency, read mode, set frequency, set one of these modes.
 * Every command passes this check, so nothing such as T (transmit) can be sent.
 */
export const mayRigSend = (cmd: string) => /^(?:f|m|F [1-9]\d{0,11}|M (?:CW|RTTY|USB|LSB|AM|FM|PKTUSB|PKTLSB) 0)$/.test(cmd);

let rigSend: ((cmd: string, lines: number) => Promise<string[]>) | null = null;
export function rigctld(host: string, port: number) {
  let stopped = false;
  // A command that was still waiting fails after the link was turned off, and must not show as a fault then.
  const say = (v: object) => { if (!stopped) set('rig', v); };
  let sock: net.Socket | null = null;
  let timer: NodeJS.Timeout;
  const connect = () => {
    say({ state: 'connecting' });
    let buf = '';
    const queue: { lines: number; done: (l: string[]) => void; fail: (e: Error) => void }[] = [];
    const s = (sock = net.connect({ host, port }));
    s.setTimeout(8000, () => s.destroy(new Error('No reply from rigctld')));
    s.on('data', (d) => {
      buf += d.toString();
      while (queue.length) {
        const parts = buf.split('\n');
        const err = /^RPRT -\d+/.test(parts[0]) && parts.length > 1;
        const n = err ? 1 : queue[0].lines;
        if (parts.length <= n) break;
        buf = parts.slice(n).join('\n');
        const q = queue.shift()!;
        if (err) q.fail(new Error('Radio refused the command (' + parts[0] + ')')); else q.done(parts.slice(0, n));
      }
    });
    const send = (cmd: string, lines: number) => new Promise<string[]>((done, fail) => {
      if (!mayRigSend(cmd)) return fail(new Error('That radio command is not allowed'));
      // A closed link would never answer.
      if (s.destroyed) return fail(new Error('Radio link closed'));
      queue.push({ lines, done, fail }); s.write(cmd + '\n');
    });
    s.on('connect', async () => {
      rigSend = send;
      while (!stopped && !s.destroyed) {
        try {
          const [f] = await send('f', 1);
          const [mode] = await send('m', 2);
          if (Number(f) / 1e6 !== equipment.rig.mhz || mode !== equipment.rig.mode || equipment.rig.state !== 'connected') say({ state: 'connected', mhz: Number(f) / 1e6, mode, detail: undefined });
        } catch (e: any) { say({ state: 'error', detail: e.message }); }
        await new Promise((r) => setTimeout(r, 1000));
      }
    });
    s.on('error', (e) => say({ state: 'error', detail: e.message }));
    s.on('close', () => {
      if (rigSend === send) rigSend = null;
      for (const q of queue) q.fail(new Error('Radio link closed'));
      if (!stopped) { if (equipment.rig.state === 'connected') say({ state: 'error', detail: 'Disconnected' }); timer = setTimeout(connect, 10000); }
    });
  };
  connect();
  return () => { stopped = true; clearTimeout(timer); sock?.destroy(); };
}

const setTo = async (send: NonNullable<typeof rigSend>, cmd: string) => {
  const [reply] = await send(cmd, 1);
  if (reply.trim() !== 'RPRT 0') throw new Error('Unexpected reply from the radio');
};
let tuning = false;
/** Resolves with a note to show, or an empty string. */
export async function tune(mhz: number, mode?: string, info?: string): Promise<string> {
  if (!station().integrations.rigctld.allowTune) throw new Error('Tuning from the map is turned off under Setup');
  const send = rigSend;
  if (!send || equipment.rig.state !== 'connected') throw new Error('The radio is not connected');
  const { licence, extraMarginHz } = section<Settings>('privileges');
  if (licence === 'none') throw new Error(CHOOSE_CLASS);
  if (equipment.wsjtx.transmitting) throw new Error('WSJT-X is transmitting. Try again after it stops.');
  const plan = planTune({ mhz, mode, info, licence, extraMarginHz });
  if (!plan.ok) throw new Error(plan.reason);
  if (tuning) throw new Error('The radio is still being tuned. Try again in a moment.');
  tuning = true;
  try {
    await setTo(send, 'F ' + plan.hz);
    try { await setTo(send, 'M ' + plan.rigMode + ' 0'); } catch { throw new Error('The frequency was set but the radio kept its old mode. Check the mode before you transmit.'); }
  } finally { tuning = false; }
  return plan.note ?? '';
}
