// Shows alerts in this browser: a message on the page and, if allowed, a desktop notification.
import type { Popup } from '../shared/notices.ts';
import { onPopup, setState, toast } from './store.ts';
import { flyTo } from './map/current.ts';

const KEY = 'hri-alert-here';
/** On by default only on the computer that runs the program, so a borrowed phone stays quiet. */
export function alertsHere(): boolean {
  try { const v = localStorage.getItem(KEY); if (v) return v === 'yes'; } catch { /* private window */ }
  return ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
}
export const setAlertsHere = (on: boolean) => { try { localStorage.setItem(KEY, on ? 'yes' : 'no'); } catch { /* private window */ } };
export const desktopState = (): NotificationPermission | 'none' => ('Notification' in window ? Notification.permission : 'none');

function beep() {
  try {
    const a = new AudioContext();
    const o = a.createOscillator();
    const g = a.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.15, a.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 0.6);
    o.connect(g).connect(a.destination);
    o.start();
    o.stop(a.currentTime + 0.6);
    o.onended = () => { a.close(); };
  } catch { /* browsers block sound until the page is used */ }
}
function show(p: Popup) {
  toast(p.body, { title: p.title, urgent: p.level === 'urgent' });
  if (p.sound) beep();
  if (desktopState() !== 'granted') return;
  try {
    const n = new Notification(p.title, { body: p.body, tag: p.id, requireInteraction: p.level === 'urgent' });
    n.onclick = () => { window.focus(); setState({ tab: 'now' }); if (p.lat !== undefined && p.lon !== undefined) flyTo(p.lat, p.lon, 6); n.close(); };
  } catch { /* some phones allow notifications only from a service worker */ }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function arrive(p: Popup) {
  if (!alertsHere()) return;
  // The first tab to take the lock shows the alert for all. Hidden tabs hold back, so a visible one wins.
  if (document.hidden) await wait(400);
  if (!navigator.locks) return show(p);
  await navigator.locks.request('hri-' + p.id, { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    show(p);
    await wait(30000);
  });
}
export function startNotify() {
  const f = (p: Popup) => { void arrive(p); };
  onPopup.add(f);
  return () => { onPopup.delete(f); };
}
