import { useEffect, useMemo, useState } from 'react';
import { BAD_GRID, NEAR_SUN, NOISY_SKY, distanceLossDb, dopplerHz, echoSeconds, gridPlace, moonElevation, moonPlan, nearPeak, noWindowText, pathLossDb, showersAt, skyNoiseHigh, sunClose, type MoonWindow } from '../../../shared/astro.ts';
import type { Settings } from '../../../shared/features/astro.ts';
import { sublunar } from '../../../shared/geo.ts';
import { saveSection, toast, useNow, useSection, useStore } from '../../store.ts';

const HOUR = 3600000;
const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const day = (t: number) => new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const deg = (x: number) => Math.round(x) + '°';

/** What all panels here need. The time moves in whole minutes, so long work is done once a minute at most. */
export function useSky() {
  const station = useStore((s) => s.station)!;
  const set = useSection<Settings>('astro');
  const now = Math.floor(useNow(5000) / 60000) * 60000;
  const partner = useMemo(() => gridPlace(set.partnerGrid), [set.partnerGrid]);
  return { station, set, now, partner, badGrid: set.partnerGrid !== '' && !partner };
}
function useWindows() {
  const sky = useSky();
  const { station, partner, now, set } = sky;
  const { lat, lon } = station;
  const plan = useMemo(() => moonPlan({ lat, lon }, partner, now, 168, set.moonMinEl), [lat, lon, partner, now, set.moonMinEl]);
  return { ...sky, ...plan };
}
const span = (w: MoonWindow, now: number) => {
  const end = (new Date(w.end).toDateString() === new Date(Math.max(w.start, now)).toDateString() ? '' : day(w.end) + ' ') + hm(w.end) + (w.cut ? ' or later' : '');
  return w.start <= now ? 'Open now until ' + end : day(w.start) + ' ' + hm(w.start) + ' to ' + end;
};

function PartnerGrid({ saved }: { saved: string }) {
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  const typed = text.trim();
  const bad = typed !== '' && !gridPlace(typed);
  const save = () => { if (!bad && typed !== saved) saveSection('astro', { partnerGrid: typed }).catch((e) => toast(e.message)); };
  return <form className="field" onSubmit={(e) => { e.preventDefault(); save(); }}>
    <label className="field"><span>Partner grid</span><input maxLength={8} value={text} aria-invalid={bad} onChange={(e) => setText(e.target.value)} onBlur={save} /></label>
    <small className={bad ? 'err' : ''}>{bad ? BAD_GRID : 'Grid square of the station you want to work. Leave empty for your station alone.'}</small>
  </form>;
}

export function MoonPanel() {
  const { station, set, now, partner, badGrid, windows, seen } = useWindows();
  const moon = sublunar(now);
  const here = moonElevation(station, now);
  const there = partner ? moonElevation(partner, now) : null;
  return <section className="astro">
    <h2>Moonbounce</h2>
    <PartnerGrid saved={set.partnerGrid} />
    {badGrid ? <p className="dim">The saved partner grid is not valid. These times are for your station alone.</p> : null}
    <h3>{partner ? 'Moon up at both stations' : 'Moon up at your station'}, next 7 days</h3>
    {windows.length ? <ul className="list">{windows.slice(0, 5).map((w) => <li key={w.end}><b>{span(w, now)}</b>
      <small>Highest {deg(w.max[0])} here{partner ? ', ' + deg(w.max[1]) + ' at the partner' : ''}</small></li>)}</ul> : <p>{noWindowText(seen, set.moonMinEl)}</p>}
    <p className="dim">Counted from {set.moonMinEl}° elevation. Times are local to this computer.</p>
    <h3>Now</h3>
    <dl>
      <dt>Moon elevation here</dt><dd>{here.toFixed(1)}°</dd>
      {there !== null ? <><dt>Moon elevation at the partner</dt><dd>{there.toFixed(1)}°</dd></> : null}
      <dt>Distance loss</dt><dd>{distanceLossDb(moon.distanceKm).toFixed(1)} dB</dd>
      <dt>Echo time</dt><dd>{echoSeconds(moon.distanceKm).toFixed(2)} s</dd>
    </dl>
    <table className="plain" aria-label="Doppler and path loss by band">
      <thead><tr><th scope="col">Band</th><th scope="col">Own-echo Doppler, approximate</th><th scope="col">Path loss</th></tr></thead>
      <tbody>{[50, 144, 432].map((mhz) => { const hz = Math.round(dopplerHz(station, station, now, mhz)); return <tr key={mhz}><th scope="row">{mhz} MHz</th><td>{here < 0 ? 'Moon is down' : (hz > 0 ? '+' : '') + hz + ' Hz'}</td><td>{pathLossDb(mhz, moon.distanceKm).toFixed(1)} dB</td></tr>; })}</tbody>
    </table>
    {skyNoiseHigh(now, set.galacticDeg) ? <p className="note">{NOISY_SKY}</p> : null}
    {sunClose(now, set.sunDeg) ? <p className="note">{NEAR_SUN}</p> : null}
  </section>;
}

export function SkyToday() {
  const { now, partner, windows } = useWindows();
  const w = windows[0]?.start < now + 24 * HOUR ? windows[0] : null;
  const showers = showersAt(now, 1);
  const peaks = [...showers.active, ...showers.soon].filter((x) => nearPeak(x, now, 1));
  if (!w && !peaks.length) return null;
  return <section className="astro">
    <h2>Sky today</h2>
    {w ? <p>Moon up {partner ? 'at both stations' : 'here'}: {span(w, now)}</p> : null}
    {peaks.map((x) => <p key={x.shower.name}>{x.shower.name} meteor shower {x.peak < now ? 'has just passed its peak' : 'is near its peak'}</p>)}
  </section>;
}
