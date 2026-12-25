// The HF radio through Hamlib rigctld. It may set frequency and mode when the station owner turns on
// allowTune. Nothing here can key a transmitter.
import net from 'node:net';
import { planTune, type Licence } from '../../shared/privileges.ts';
import { section, station } from '../config.ts';
import { equipment, set } from './state.ts';

let rigSend: ((cmd: string, lines: number) => Promise<string[]>) | null = null;
export function rigctld(host: string, port: number) {
  let stopped = false;
  let sock: net.Socket | null = null;
  let timer: NodeJS.Timeout;
  const connect = () => {
    set('rig', { state: 'connecting' });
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
    const send = (cmd: string, lines: number) => new Promise<string[]>((done, fail) => { queue.push({ lines, done, fail }); s.write(cmd + '\n'); });
    s.on('connect', async () => {
      rigSend = send;
      while (!stopped && !s.destroyed) {
        try {
          const [f] = await send('f', 1);
          const [mode] = await send('m', 2);
          if (Number(f) / 1e6 !== equipment.rig.mhz || mode !== equipment.rig.mode || equipment.rig.state !== 'connected') set('rig', { state: 'connected', mhz: Number(f) / 1e6, mode, detail: undefined });
        } catch (e: any) { set('rig', { state: 'error', detail: e.message }); }
        await new Promise((r) => setTimeout(r, 1000));
      }
    });
    s.on('error', (e) => set('rig', { state: 'error', detail: e.message }));
    s.on('close', () => {
      if (rigSend === send) rigSend = null;
      for (const q of queue) q.fail(new Error('Radio link closed'));
      if (!stopped) { if (equipment.rig.state === 'connected') set('rig', { state: 'error', detail: 'Disconnected' }); timer = setTimeout(connect, 10000); }
    });
  };
  connect();
  return () => { stopped = true; clearTimeout(timer); sock?.destroy(); };
}

/** Resolves with a note to show, or an empty string. */
export async function tune(mhz: number, mode?: string, info?: string): Promise<string> {
  if (!station().integrations.rigctld.allowTune) throw new Error('Tuning from the map is turned off under Setup');
  if (!rigSend) throw new Error('The radio is not connected');
  const { licence = 'none', extraMarginHz = 0 } = section<{ licence?: Licence; extraMarginHz?: number }>('privileges');
  const plan = planTune({ mhz, mode, info, licence, extraMarginHz });
  if (!plan.ok) throw new Error(plan.reason);
  await rigSend('F ' + plan.hz, 1);
  if (plan.rigMode) await rigSend('M ' + plan.rigMode + ' 0', 1);
  return plan.note ?? '';
}
