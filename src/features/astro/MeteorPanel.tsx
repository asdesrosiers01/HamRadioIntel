import { IMO_CREDIT, midpoint, nearPeak, radiant, seasonNotes, showersAt, type Season } from '../../../shared/astro.ts';
import type { LatLon } from '../../../shared/geo.ts';
import { compass } from '../../../shared/orbits.ts';
import { useSky } from './MoonPanel.tsx';

const date = (t: number) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const peakText = ({ shower, peak }: Season) => {
  if (shower.dateOnly) return 'Peak ' + date(peak);
  const hour = Math.round(peak / 3600000) * 3600000;
  return 'Peak ' + date(hour) + ', about ' + String(new Date(hour).getUTCHours()).padStart(2, '0') + ' UT';
};

function Row({ x, now, place, path, days }: { x: Season; now: number; place: LatLon; path: boolean; days: number }) {
  const r = nearPeak(x, now, days) ? radiant(place, x.shower, now) : null;
  const where = r ? ', ' + Math.round(r.el) + '° high in the ' + compass(r.az) : '';
  return <li><b>{x.shower.name}</b>
    <div>{peakText(x)}</div>
    <small>Up to {x.shower.zhr} an hour at the peak, under a perfect dark sky. Speed {x.shower.kms} km/s.</small>
    {r ? <div>{path ? (r.el < 0 ? 'Radiant below the horizon: no shower scatter expected' : 'Radiant up at the path midpoint' + where) : r.el < 0 ? 'Radiant below the horizon here' : 'Radiant up here' + where}</div> : null}
    {seasonNotes(x).map((n) => <small key={n}>{n}</small>)}
  </li>;
}

export function MeteorPanel() {
  const { station, set, now, partner } = useSky();
  const { active, soon, next } = showersAt(now, set.upcomingDays);
  const place = partner ? midpoint(station, partner) : station;
  const list = (rows: Season[]) => <ul className="list">{rows.map((x) => <Row key={x.shower.name} x={x} now={now} place={place} path={!!partner} days={set.showerDays} />)}</ul>;
  return <section className="astro">
    <h2>Meteor showers</h2>
    <h3>Active now</h3>
    {active.length ? list(active) : <p>None of the ten main showers is active.</p>}
    {soon.length ? <><h3>Peaks in the next {set.upcomingDays} days</h3>{list(soon)}</> : null}
    {next ? <p>Next peak{active.length || soon.length ? ' after these' : ''}: {next.shower.name}, {peakText(next).slice(5)}</p> : null}
    <p className="dim">Random meteors are best near 6 am local time.</p>
    <p className="dim"><a href="https://www.imo.net" target="_blank" rel="noopener noreferrer">{IMO_CREDIT}</a>, 2027 Meteor Shower Calendar. Peak times and radiant positions are calculated by this program.</p>
  </section>;
}
