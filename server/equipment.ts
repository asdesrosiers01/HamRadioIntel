// Local radios. All listen-only, except that rigctld may set frequency and mode when the station owner
// turns on allowTune. Nothing here can key a transmitter. Each link is in server/links/.
import { station } from './config.ts';
import { meshcore } from './links/mesh.ts';
import { rigctld } from './links/rig.ts';
import { set } from './links/state.ts';
import { wsjtx } from './links/wsjtx.ts';

export { live } from './core/live.ts';
export { equipment, type MeshContact, type MeshPacket } from './links/state.ts';
export { tune } from './links/rig.ts';
export { parseWsjtx } from './links/wsjtx.ts';
export { MeshFrames, meshFrame, parseMesh } from './links/mesh.ts';

const LINKS = {
  rigctld: ['rig', () => { const c = station().integrations.rigctld; return c.enabled ? rigctld(c.host, c.port) : null; }],
  wsjtx: ['wsjtx', () => { const c = station().integrations.wsjtx; return c.enabled ? wsjtx(c.port, c.multicast, c.otherComputers) : null; }],
  meshcore: ['mesh', () => { const c = station().integrations.meshcore; return c.enabled ? meshcore(c) : null; }],
} as const;
const stops = new Map<string, () => void>();
/** Restart all three links, or only those whose own settings changed. */
export function restartEquipment(changed?: ReadonlySet<string>) {
  for (const [k, [name, start]] of Object.entries(LINKS)) {
    if (changed && !changed.has(k)) continue;
    stops.get(k)?.();
    stops.delete(k);
    set(name, { state: 'off', detail: undefined, ...(name === 'wsjtx' ? { transmitting: false } : {}) });
    const stop = start();
    if (stop) stops.set(k, stop);
  }
}
