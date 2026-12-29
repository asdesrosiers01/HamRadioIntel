import { useCallback, useEffect, useState } from 'react';
import type { Card } from '../../../shared/emergency.ts';
import { api } from '../../store.ts';

export type Held<T> = { card: Card<T> | null; /** The program did not answer. */ error: string };
/** Reads a card, and again after 5 seconds while it is loading. */
export function useCard<T>(path: string, seconds: number): Held<T> & { reload: () => void } {
  const [held, setHeld] = useState<Held<T> & { path: string }>({ card: null, error: '', path });
  const [n, setN] = useState(0);
  useEffect(() => {
    let on = true;
    let timer = 0;
    const run = async () => {
      let wait = seconds;
      try {
        const card = await api<Card<T>>(path);
        if (!on) return;
        setHeld({ card, error: '', path });
        if (card.state === 'loading') wait = 5; else if (card.state === 'failed') wait = Math.min(60, seconds || 60);
      } catch (e: any) { if (!on) return; setHeld((h) => ({ card: h.path === path ? h.card : null, error: e.message, path })); wait = 30; }
      if (wait) timer = window.setTimeout(run, wait * 1000);
    };
    void run();
    return () => { on = false; clearTimeout(timer); };
  }, [path, seconds, n]);
  // After the band is changed, the old figures must not stand under the new name.
  return { ...(held.path === path ? held : { card: null, error: '' }), reload: useCallback(() => setN((x) => x + 1), []) };
}
/** The time, with the date when it is not today. */
export const hm = (t: number) => {
  const d = new Date(t);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + time;
};
export const utc = (t: number) => new Date(t).toISOString().slice(11, 16) + ' UTC';
export const miles = (km: number) => Math.round(km / 1.609344);
/** How old a card is, in words. */
export function age(c: Card<unknown> | null, what = 'Checked'): string {
  if (!c || c.state === 'loading') return 'Loading…';
  if (c.state === 'ok') return c.at ? what + ' ' + hm(c.at) + '.' : '';
  if (c.state === 'old') return c.at ? 'Old: from ' + hm(c.at) + '. ' + (c.reason ?? 'Could not refresh.') : c.reason ?? '';
  return c.state === 'off' ? c.reason ?? '' : 'Not available and not stored. ' + (c.reason ?? '');
}
