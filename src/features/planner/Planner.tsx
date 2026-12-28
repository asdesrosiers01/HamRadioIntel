import { useEffect, useState } from 'react';
import { HF_BANDS, type Mode } from '../../../shared/bands.ts';
import type { LatLon } from '../../../shared/geo.ts';
import { REGIONS } from '../../../shared/propagation.ts';
import { arrivalAngles, modelPossible, parsePlace, pathGain, planAntenna, slopeReach, slopeToward, watched, windows, wsprChances, type PlanAntenna, type PlannerReply } from '../../../shared/planner.ts';
import type { Settings } from '../../../shared/features/planner.ts';
import { getMap } from '../../map/current.ts';
import { heat } from '../../panels/Conditions.tsx';
import { Num } from '../../panels/StationForm.tsx';
import { saveSection, toast, useApi, useSection, useStore } from '../../store.ts';

const KEY = 'hri-planner';
type Kept = { place: string; watts?: number; what?: PlanAntenna };
const read = (): Kept => { try { const k = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return { ...k, place: typeof k.place === 'string' ? k.place : '' }; } catch { return { place: '' }; } };
const clock = (h: number) => String(((h % 24) + 24) % 24).padStart(2, '0') + ':00';
const signed = (x: number) => (x > 0 ? '+' : '') + x.toFixed(1);

export function Planner() {
  const [kept, setKept] = useState(read);
  const [place, setPlace] = useState<LatLon | null>(() => parsePlace(kept.place));
  const keep = (p: Partial<Kept>) => setKept((k) => ({ ...k, ...p }));
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(kept)); } catch { /* private window */ } }, [kept]);
  useEffect(() => { const t = setTimeout(() => setPlace(parsePlace(kept.place)), 500); return () => clearTimeout(t); }, [kept.place]);
  const r = useApi<PlannerReply>(place ? 'planner?lat=' + place.lat + '&lon=' + place.lon : null, 600);
  // An earlier answer stays until the new one comes, so it must belong to this place.
  const d = place && r.data && r.data.place.lat === place.lat && r.data.place.lon === place.lon ? r.data : null;
  const chosen = REGIONS.find((x) => kept.place === x.points[0].lat + ', ' + x.points[0].lon)?.id ?? '';
  return <section>
    <h2>Path planner</h2>
    <p className="dim">When to call one place, and on which band.</p>
    <div className="two">
      <label className="field"><span>Grid square or lat, lon</span><input value={kept.place} placeholder="JO50 or 50, 10" onChange={(e) => keep({ place: e.target.value })} /></label>
      <label className="field"><span>Or a region</span><select value={chosen} onChange={(e) => { const x = REGIONS.find((g) => g.id === e.target.value); if (x) keep({ place: x.points[0].lat + ', ' + x.points[0].lon }); }}><option value="">Choose</option>{REGIONS.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
    </div>
    <button type="button" onClick={() => { toast('Click the place on the map.'); getMap()?.once('click', (e) => keep({ place: e.lngLat.lat.toFixed(2) + ', ' + e.lngLat.wrap().lng.toFixed(2) })); }}>Pick on map</button>
    {kept.place.trim() && !parsePlace(kept.place) ? <p className="dim">Enter 4 or more characters of a grid square, or two numbers such as 50, 10.</p>
      : !place ? null : d ? <Plan d={d} kept={kept} keep={keep} reload={r.reload} /> : r.error ? <p className="err">{r.error}</p> : <p className="dim">Checking a week of reports. This can take half a minute.</p>}
  </section>;
}

function Plan({ d, kept, keep, reload }: { d: PlannerReply; kept: Kept; keep: (p: Partial<Kept>) => void; reload: () => void }) {
  const mode = useStore((s) => s.mode);
  const { threshold, wspr } = useSection<Settings>('planner');
  const watts = kept.watts ?? d.watts;
  const now = planAntenna(d.antenna);
  const first = Math.round(d.start / 3600000) % 24;
  const local = (h: number) => new Date(d.start + ((h - first + 24) % 24) * 3600000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const bandsFor = (a: PlanAntenna, m: Mode = mode) => HF_BANDS.map((b) => {
    const gain = pathGain(a, b.mhz, d.km, d.bearing);
    const seen = watched(d.evidence, b.id);
    const chances = seen ? wsprChances(d.evidence.rows.filter((x) => x.band === b.id), m, watts, gain - pathGain(d.reference, b.mhz, d.km, d.bearing)) : null;
    const extra = gain - pathGain(now, b.mhz, d.km, d.bearing) + 10 * Math.log10(watts / d.watts);
    return { id: b.id, mhz: b.mhz, gain, chances, best: chances ? Math.max(...chances) : null, windows: chances ? windows(chances, threshold) : [], possible: (d.model[b.id] ?? []).map((x) => modelPossible(x + extra, m, b.mhz)) };
  });
  const bands = bandsFor(now);
  const good = bands.filter((b) => b.windows.length).sort((a, b) => b.windows[0].peak - a.windows[0].peak || b.windows[0].mean - a.windows[0].mean).slice(0, 3);
  const top = bands.filter((b) => b.best).sort((a, b) => b.best! - a.best!)[0];
  const e = d.evidence;
  const days = (band: string, h: number) => e.rows.find((x) => x.band === band && x.h === h)?.days ?? 0;
  const span = (w: { from: number; hours: number }) => (w.hours === 24 ? 'all day' : clock(w.from) + ' to ' + clock(w.from + w.hours) + ' UTC (' + local(w.from) + ' to ' + local(w.from + w.hours) + ' here)');
  return <>
    <p>{Math.round(d.km).toLocaleString()} km, beam {Math.round(d.bearing) % 360}°, grid {d.place.grid}.</p>
    {good.length ? <ul className="list">{good.map((b) => <li key={b.id}><b>{b.id}</b> {span(b.windows[0])}, best {b.windows[0].peak}%</li>)}</ul>
      : top ? <p>No hour reaches {threshold}% in {mode}. Best is {top.id} at {clock(top.chances!.indexOf(top.best!))} UTC, {top.best}%.</p>
      : e.state === 'ok' || e.state === 'stale' ? <p>Too few WSPR reports on this path to plan from.</p> : null}
    {e.state === 'stale' ? <p className="note">WSPR reports could not be refreshed. These are from {new Date(e.at!).toLocaleString()}.</p>
      : e.state !== 'ok' ? <p className="note">{e.reason} The dots are model guesses and often wrong.</p> : null}
    {wspr ? null : <div><button type="button" onClick={() => saveSection('planner', { wspr: true }).then(reload, (x) => toast(x.message))}>Turn on WSPR reports</button><p className="dim">Much better than the model. For each place you choose, wspr.live is sent the areas around your 4-character grid square and that place's.</p></div>}
    {d.storm ? <p className="note">{d.storm}</p> : null}
    {d.basisOk ? null : <p className="dim">The model has no recent solar data.</p>}
    <h3>Next 24 hours, {mode}</h3>
    <div className="day">
      {(['here', 'there'] as const).map((w) => <div key={w} className="dayrow" role="img" aria-label={'Daylight ' + w}><span>{w === 'here' ? 'Here' : 'There'}</span>{d.sun[w].map((up, i) => <i key={i} style={{ height: 6, background: up ? '#f2b84b' : 'var(--line)' }} title={clock(first + i) + ' UTC: ' + (up ? 'day ' : 'night ') + w} />)}</div>)}
      {bands.map((b) => <div key={b.id} className="dayrow" role="img" aria-label={b.id + ': ' + (b.chances ? 'best ' + b.best + '%' + (b.windows.length ? ', ' + b.windows.map(span).join(' and ') : '') : b.possible.some(Boolean) ? 'no reports to judge by; possible at ' + b.possible.flatMap((x, i) => (x ? [clock(first + i)] : [])).join(', ') + ' UTC, from the model only' : 'no reports to judge by')}>
        <span>{b.id}</span>{Array.from({ length: 24 }, (_, i) => {
          const h = (first + i) % 24;
          const at = b.id + ' ' + clock(h) + ' UTC: ';
          if (!b.chances) return <i key={i} className={b.possible[i] ? 'maybe' : ''} title={at + (b.possible[i] ? 'possible. Model only, too few reports.' : 'too few reports to say.')} />;
          const p = b.chances[h];
          return <i key={i} style={{ background: p < 5 ? 'var(--line)' : heat(p).background }} title={at + p + '%. WSPR heard on ' + days(b.id, h) + ' of 7 days.'} />;
        })}</div>)}
      <div className="dayrow axis"><span>UTC</span>{Array.from({ length: 24 }, (_, i) => <i key={i}>{i % 4 === 0 ? clock(first + i).slice(0, 2) : ''}</i>)}</div>
    </div>
    <p className="dim">In how many of 100 such hours a typical WSPR station there would hear you well enough for {mode}. It is not the chance of a contact: somebody must also be listening. Dots are guesses from the model. A blank band has too few reports to judge.</p>
    <Num key={'w' + d.watts} label={'Power (W), 0.1 to 2000'} value={watts} onChange={(v) => keep({ watts: v !== undefined && v >= 0.1 && v <= 2000 ? v : undefined })} />
    <WhatIf d={d} now={now} what={kept.what ?? null} keep={(what) => keep({ what })} before={bands} after={kept.what ? bandsFor(kept.what) : bands} />
    <p className="dim">Based on WSPR reports from the last 7 days between your area and this one, both directions together. Where few people run WSPR, the numbers read too low. WSPR data: wspr.live / wsprnet.org.</p>
  </>;
}

type Line = { id: string; mhz: number; gain: number; best: number | null };
function WhatIf({ d, now, what, keep, before, after }: { d: PlannerReply; now: PlanAntenna; what: PlanAntenna | null; keep: (a?: PlanAntenna) => void; before: Line[]; after: Line[] }) {
  const [rev, setRev] = useState(0);
  const a = what ?? now;
  const height = (a.heightM + (a.endHeightM ?? a.heightM)) / 2;
  const upright = a.type === 'vertical' || a.type === 'collinear';
  const set = (p: Partial<PlanAntenna>) => keep({ ...a, ...p });
  const toward = slopeToward(a, d.bearing);
  const low = arrivalAngles(d.km)[0];
  const top = [...after].sort((x, y) => (y.best ?? -1) - (x.best ?? -1))[0];
  return <details>
    <summary>What if the antenna were different?</summary>
    <p className="dim">Starts from {now.name}. Nothing here is saved to your station.</p>
    <div key={rev} className="stack" style={{ gap: 8 }}>
      <div className="two">
        {upright ? <p className="dim">This model ignores height for verticals.</p> : <Num label={'Height (m), now ' + (height * 3.28084).toFixed(0) + ' ft'} value={Math.round(height * 10) / 10} onChange={(v) => { if (v !== undefined && v > 0 && v <= 200) set({ heightM: v, endHeightM: undefined }); }} />}
        <Num optional label={a.type === 'yagi' ? 'Beam points (°)' : 'Wire runs (°)'} value={a.azimuthDeg} onChange={(v) => set({ azimuthDeg: v === undefined ? undefined : ((v % 360) + 360) % 360 })} />
      </div>
      <div className="two">
        <Num optional label="Ground slope (°)" value={a.groundSlopeDeg} onChange={(v) => set({ groundSlopeDeg: v === undefined ? undefined : Math.min(45, Math.max(0, v)) })} />
        <Num optional label="Ground falls toward (°)" value={a.slopeAzimuthDeg} onChange={(v) => set({ slopeAzimuthDeg: v })} />
      </div>
    </div>
    <div className="buttons">
      {upright ? null : <button type="button" onClick={() => { set({ azimuthDeg: Math.round(d.bearing + (a.type === 'yagi' ? 0 : 90)) % 360 }); setRev(rev + 1); }}>Aim at this place</button>}
      <button type="button" disabled={!what} onClick={() => { keep(undefined); setRev(rev + 1); }}>Reset</button>
    </div>
    {a.groundSlopeDeg && a.slopeAzimuthDeg === undefined ? <p className="dim">Give the direction the ground falls, or the slope is left out.</p>
      : toward < 0 && -toward > low ? <p className="note">The hill blocks the lowest path.</p>
      : toward > 0.5 ? <p className="dim">The slope counts in full only if the ground keeps falling for about {Math.round(slopeReach(top.mhz, height, low + toward) / 10) * 10} m on {top.id}.</p> : null}
    <table className="plain"><thead><tr><th>Band</th><th>Gain now</th><th>What if</th><th>Change</th><th>Best chance</th></tr></thead><tbody>
      {before.map((b, i) => <tr key={b.id}><th>{b.id}</th><td>{b.gain.toFixed(1)} dBi</td><td>{after[i].gain.toFixed(1)} dBi</td><td>{signed(after[i].gain - b.gain)} dB</td><td>{b.best === null ? '-' : b.best + '% to ' + after[i].best + '%'}</td></tr>)}
    </tbody></table>
    <p className="dim">A simple antenna formula over even ground. Use the differences as a guide, not a measurement.</p>
  </details>;
}
