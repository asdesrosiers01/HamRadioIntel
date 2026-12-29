import { useEffect, useState } from 'react';
import type { StationBasics } from '../../shared/types.ts';
import { ORBITS_MS, closing, compass, loadSats, look, passes, type Pass, type Sat } from '../sats.ts';
import type { StaleList } from '../../shared/ages.ts';
import { replies, saveStation, toast, useApi, useNow, useStore } from '../store.ts';
import { Age } from './Age.tsx';
import { Slot } from './Slot.tsx';

const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const wait = (ms: number) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; };

/** Every satellite in the amateur and station groups, once each. */
export function useSatellites() {
  const [r, set] = useState<{ sats: Sat[]; error: string | null }>({ sats: [], error: null });
  useEffect(() => {
    const run = () => Promise.all([loadSats('amateur'), loadSats('stations')]).then(
      ([a, b]) => set({ sats: [...new Map([...a, ...b].map((s) => [s.id, s])).values()].sort((x, y) => x.name.localeCompare(y.name)), error: null }),
      (e) => set((old) => ({ sats: old.sats, error: e.message })));
    run();
    const t = setInterval(run, ORBITS_MS + 60000);
    return () => clearInterval(t);
  }, []);
  return r;
}
export function usePasses(sats: Sat[], st: StationBasics): Pass[] {
  const [list, set] = useState<Pass[]>([]);
  useEffect(() => {
    const run = () => set(sats.filter((s) => st.notify.satellites.includes(s.name)).flatMap((s) => passes(s, st, Date.now(), 24, st.notify.minElevation)).sort((a, b) => a.start - b.start));
    run();
    const t = setInterval(run, 300000);
    return () => clearInterval(t);
  }, [sats, st]);
  return list;
}
function Limit({ label, value, max, save }: { label: string; value: number; max: number; save: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const done = () => { const n = Number(text); if (text.trim() === '' || !(n >= 0 && n <= max)) { toast(label + ' must be from 0 to ' + max); setText(String(value)); } else if (n !== value) save(n); };
  return <label className="field"><span>{label}</span><input inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter') done(); }} /></label>;
}
export function Passes({ sats, error, list }: { sats: Sat[]; error: string | null; list: Pass[] }) {
  const st = useStore((s) => s.station)!;
  const now = useNow();
  const tx = useApi<Record<string, { d: string; up: number | null; down: number | null; mode: string }[]>>('transmitters');
  const notify = (p: Partial<StationBasics['notify']>) => saveStation({ notify: p }).catch((e) => toast(e.message));
  // The orbits are read by a shared loader, so their age comes from what was last heard.
  const late: StaleList = ['sats/amateur', 'sats/stations'].flatMap((k) => { const r = replies.get(k); return r?.at ? [...r.stale, ...(r.failed ? [['', r.at] as [string, number]] : [])] : []; });
  const orbitsAt = Math.min(...late.map(([, at]) => at));
  const follow = (name: string, on: boolean) => notify({ satellites: on ? [...st.notify.satellites, name] : st.notify.satellites.filter((x) => x !== name) });
  const shown = list.filter((p) => p.end > now);
  return <div className="stack">
    <section>
      <h2>Satellite passes, next 24 hours <Age late={late} /></h2>
      {late.length && now - orbitsAt > 7 * 86400000 ? <p className="err">The orbits are {orbitsAt ? 'more than a week old' : 'of unknown age'}. Pass times may be off.</p> : null}
      <div className="two"><Limit label="Lowest peak (°)" value={st.notify.minElevation} max={90} save={(minElevation) => notify({ minElevation })} /><Limit label="Alert before (minutes)" value={st.notify.leadMinutes} max={120} save={(leadMinutes) => notify({ leadMinutes })} /></div>
      {error ? <p className="err">{error}</p> : null}{error && !sats.length ? null : !shown.length ? <p>{sats.length ? 'No passes for the satellites you follow.' : 'Loading orbits…'}</p> : <ul className="passes">{shown.slice(0, 40).map((p) => {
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
    <Slot name="sky" />
    <section><h2>Satellites to follow</h2><div className="checks">{sats.map((s) => <label key={s.id}><input type="checkbox" checked={st.notify.satellites.includes(s.name)} onChange={(e) => follow(s.name, e.target.checked)} />{s.name}</label>)}</div></section>
  </div>;
}
