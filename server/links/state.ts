// Shared state of the three built-in radio links, as sent to the page.
import { setLink, links, type LinkState } from '../core/links.ts';
import { push } from '../core/live.ts';

type Link = { state: LinkState; detail?: string };
export type MeshPacket = { time: number; snr: number; rssi: number; kind: string; route: string; hops: number; bytes: number };
export type MeshContact = { key: string; name: string; type: number; lat: number; lon: number; time: number };
export const equipment = {
  rig: { state: 'off' } as Link & { mhz?: number; mode?: string },
  wsjtx: { state: 'off' } as Link & { mhz?: number; mode?: string; transmitting?: boolean },
  mesh: { state: 'off', packets: [], contacts: [] } as Link & { name?: string; packets: MeshPacket[]; contacts: MeshContact[] },
  /** Every link, built in or from a feature. */
  get links() { return links(); },
};
const NAMES = { rig: 'HF radio', wsjtx: 'WSJT-X', mesh: 'MeshCore' };
export const set = (k: 'rig' | 'wsjtx' | 'mesh', v: object) => {
  Object.assign(equipment[k], v);
  const { packets, contacts, ...rest } = equipment[k] as any;
  setLink(NAMES[k], rest.state, rest.detail);
  push('equipment', { [k]: rest });
};
