// Which old copies went into a reply. cached() notes each one, and the reply names them in a header.
import { AsyncLocalStorage } from 'node:async_hooks';

/** Name of the source, and when its copy was fetched. 0 means that this is not known. */
export type Stale = Map<string, number>;
const current = new AsyncLocalStorage<Stale>();

/** Record that an old copy was used. Of several copies from one source the oldest counts. */
export function note(feed: string, at: number): void {
  const m = current.getStore();
  if (m) m.set(feed, Math.min(at, m.get(feed) ?? Infinity));
}
export async function collect<T>(fn: () => T | Promise<T>): Promise<{ value: T; stale: Stale }> {
  const stale: Stale = new Map();
  return { value: await current.run(stale, async () => fn()), stale };
}
export const STALE_HEADER = 'X-HRI-Stale';
/** A header may hold only plain characters. The escapes are still JSON. */
export const staleHeader = (m: Stale) => JSON.stringify([...m]).replace(/[^ -~]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
