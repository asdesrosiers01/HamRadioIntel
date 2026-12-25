// State of every connection to a radio, program or live feed. Shown in the Radios tab.
import { push } from './live.ts';

export type LinkState = 'off' | 'connecting' | 'listening' | 'connected' | 'quiet' | 'waiting' | 'blocked' | 'error';
export type LinkStatus = { name: string; state: LinkState; detail?: string; at: number };
const all = new Map<string, LinkStatus>();
export const links = (): LinkStatus[] => [...all.values()];

/** Changes are gathered for a moment, so a busy link cannot flood the page. */
let timer: NodeJS.Timeout | null = null;
export function setLink(name: string, state: LinkState, detail?: string) {
  const was = all.get(name);
  if (was?.state === state && was.detail === detail) return;
  all.set(name, { name, state, detail, at: Date.now() });
  timer ??= setTimeout(() => { timer = null; push('equipment', { links: links() }); }, 100);
  timer.unref();
}
