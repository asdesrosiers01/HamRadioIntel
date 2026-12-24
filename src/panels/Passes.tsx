import { useEffect, useRef, useState } from 'react';
import type { Station } from '../../shared/types.ts';
import { closing, loadSats, look, passes, type Pass, type Sat } from '../sats.ts';
import { send, setState, toast, useApi, useNow, useStore } from '../store.ts';

const compass = (az: number) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(az / 45) % 8];
const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const wait = (ms: number) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; };

/** Every satellite in the amateur and station groups, once each. */
export function useSatellites() {
  const [r, set] = useState<{ sats: Sat[]; error: string | null }>({ sats: [], error: null });
  useEffect(() => {
    Promise.all([loadSats('amateur'), loadSats('stations')]).then(
      ([a, b]) => set({ sats: [...new Map([...a, ...b].map((s) => [s.id, s])).values()].sort((x, y) => x.name.localeCompare(y.name)), error: null }),
      (e) => set({ sats: [], error: e.message }));
  }, []);
  return r;
}
export function usePasses(sats: Sat[], st: Station): Pass[] {
  const [list, set] = useState<Pass[]>([]);
  useEffect(() => {
    const run = () => set(sats.filter((s) => st.notify.satellites.includes(s.name)).flatMap((s) => passes(s, st, Date.now(), 24, st.notify.minElevation)).sort((a, b) => a.start - b.start));
    run();
    const t = setInterval(run, 300000);
    return () => clearInterval(t);
  }, [sats, st]);
  return list;
}
/** One heads-up per pass, on screen and (if allowed) as a desktop notification. */
export function usePassAlerts(list: Pass[], st: Station) {
  const told = useRef(new Set<string>());
  useEffect(() => {
    const check = () => {
      for (const p of list) {
        const id = p.sat.id + ':' + Math.round(p.peak / 600000);
        const lead = p.start - Date.now();
        if (told.current.has(id) || lead > st.notify.leadMinutes * 60000 || p.end < Date.now()) continue;
        told.current.add(id);
        const text = p.sat.name + (lead > 0 ? ' rises in ' + wait(lead) : ' is up now') + ' from the ' + compass(p.azStart) + ', peaking at ' + Math.round(p.maxEl) + '°';
        toast(text);
        if ('Notification' in window && Notification.permission === 'granted') new Notification('Satellite pass', { body: text });
      }
    };
    check();
    const t = setInterval(check, 15000);
    return () => clearInterval(t);
  }, [list, st]);
}

export function Passes({ sats, error, list }: { sats: Sat[]; error: string | null; list: Pass[] }) {
  const st = useStore((s) => s.station)!;
  const now = useNow();
  const tx = useApi<Record<string, { d: string; up: number | null; down: number | null; mode: string }[]>>('transmitters');
  const [perm, setPerm] = useState('Notification' in window ? Notification.permission : 'denied');
  const follow = async (name: string, on: boolean) => {
    const satellites = on ? [...st.notify.satellites, name] : st.notify.satellites.filter((x) => x !== name);
    try { const r: any = await send('config', 'PUT', { ...st, notify: { ...st.notify, satellites } }); setState({ station: r.station, configured: true }); } catch (e: any) { toast(e.message); }
  };
  const shown = list.filter((p) => p.end > now);
  return <div className="stack">
    <section>
      <div className="row"><h2>Next 24 hours</h2>{perm === 'default' ? <button onClick={() => Notification.requestPermission().then(setPerm)}>Turn on alerts</button> : null}</div>
      <p className="dim">Passes above {st.notify.minElevation}°, with a heads-up {st.notify.leadMinutes} minutes before.</p>
      {error ? <p className="err">{error}</p> : !shown.length ? <p>{sats.length ? 'No passes for the satellites you follow.' : 'Loading orbits…'}</p> : <ul className="passes">{shown.slice(0, 40).map((p) => {
        const up = p.start <= now;
        const l = up ? look(p.sat.rec, st, now) : null;
        const v = up ? closing(p.sat.rec, st, now) : 0;
        return <li key={p.sat.id + '-' + p.peak} className={up ? 'up' : ''}>
          <div><b>{p.sat.name}</b><span>{up ? 'Up now, sets in ' + wait(p.end - now) : 'in ' + wait(p.start - now)}</span></div>
          <div className="dim">{hm(p.start)} {compass(p.azStart)} to {hm(p.end)} {compass(p.azEnd)}, peak {Math.round(p.maxEl)}°</div>
          {l ? <div className="now">Azimuth {Math.round(l.az)}° · Elevation {Math.round(l.el)}° · {Math.round(l.range).toLocaleString()} km</div> : null}
          {up || p === shown[0] ? (tx.data?.[p.sat.id] ?? []).filter((t) => t.down).slice(0, 4).map((t, i) =>
            <div key={i} className="freq">{t.d}: {t.up ? 'up ' + (t.up / 1e6).toFixed(3) + ', ' : ''}down {((t.down! / 1e6) * (1 + v / 299792)).toFixed(up ? 4 : 3)} MHz{up ? ' with Doppler' : ''}</div>) : null}
        </li>;
      })}</ul>}
    </section>
    <section><h2>Satellites to follow</h2><div className="checks">{sats.map((s) => <label key={s.id}><input type="checkbox" checked={st.notify.satellites.includes(s.name)} onChange={(e) => follow(s.name, e.target.checked)} />{s.name}</label>)}</div></section>
  </div>;
}
