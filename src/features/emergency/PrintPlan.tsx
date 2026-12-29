// The paper pages: the plan in the block layout of ICS 205, and the situation as last known. Hidden on the screen.
import { BOARD, BOARD_STATES, DIRECTIONS, alertsLine, exactly, fourDecimals, isAnalog, type BoardKey, type Card, type EmergencyState, type PlanRow, type Repeaters, type Simplex, type Weather } from '../../../shared/emergency.ts';
import { OUTCOME_WORDS, WORDS } from '../../../shared/reach.ts';
import { hm, utc } from './use.ts';
import { internetText, netTime, rangeText, simplexNote } from './View.tsx';

const date = (t: string) => t.slice(5, 7) + '/' + t.slice(8, 10) + '/' + t.slice(0, 4);
const clock = (t: string) => t.slice(11, 16);
/** The short name of the zone on that day, such as EST. */
const short = (tz: string, t: string) => { try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(t + ':00Z')).find((p) => p.type === 'timeZoneName')?.value ?? ''; } catch { return ''; } };
const freq = (hz: number | null, w: string) => (hz === null ? '' : (fourDecimals(hz) + ' ' + w).trim());
const HEAD = ['Zone Grp.', 'Ch #', 'Function', 'Channel Name/Trunked Radio System Talkgroup', 'Assignment', 'RX Freq N or W', 'RX Tone/NAC', 'TX Freq N or W', 'TX Tone/NAC', 'Mode (A, D, or M)', 'Remarks'];
/** The exact frequency when four decimals do not show it, unless the remarks already say it. */
const remarks = (r: PlanRow) => [r.remarks, ...[exactly(r.rxHz), r.txHz === r.rxHz ? '' : exactly(r.txHz)].filter((x) => x && !r.remarks.includes(x))].filter(Boolean).join('. ');

export function PrintPlan({ st, now, weather, repeaters, simplex, band, situation }: { st: EmergencyState; now: number; weather: Card<Weather> | null; repeaters: Card<Repeaters> | null; simplex: Simplex | null; band: string; situation: boolean }) {
  const p = st.plan;
  const z = (t: string) => clock(t) + ' ' + short(p.zoneName, t);
  const w = weather?.data;
  const reps = repeaters?.data?.items.filter((x) => isAnalog(x.mode)).slice(0, 12);
  return <div className="em-print" aria-hidden="true">
    <h1>INCIDENT RADIO COMMUNICATIONS PLAN (ICS 205)</h1>
    <div className="em-blocks">
      <div><b>1. Incident Name:</b><p>{p.incident}</p></div>
      <div><b>2. Date/Time Prepared:</b><p>Date: {date(p.preparedAt)}<br />Time: {z(p.preparedAt)}</p></div>
      <div><b>3. Operational Period:</b><p>Date From: {date(p.from)} &nbsp; Date To: {date(p.to)}<br />Time From: {z(p.from)} &nbsp; Time To: {z(p.to)}</p></div>
    </div>
    <table><caption>4. Basic Radio Channel Use:</caption><thead><tr>{HEAD.map((h) => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{p.rows.map((r) => <tr key={r.id}><td>{r.zone}</td><td>{r.ch}</td><td>{r.function}</td><td>{r.name}</td><td>{r.assignment}</td><td>{freq(r.rxHz, r.rxWidth)}</td><td>{r.rxTone}</td><td>{r.txHz !== null ? freq(r.txHz, r.txWidth) : r.txUnknown ? 'Unknown' : r.rxHz !== null ? 'RX only' : ''}</td><td>{r.txTone}</td><td>{r.mode}</td><td>{remarks(r)}</td></tr>)}
        {Array.from({ length: Math.max(0, 10 - p.rows.length) }, (_, i) => <tr key={'e' + i}>{HEAD.map((h) => <td key={h}>&nbsp;</td>)}</tr>)}</tbody></table>
    <div className="em-blocks em-one"><div><b>5. Special Instructions:</b><p className="em-text">{p.instructions}</p></div></div>
    <div className="em-blocks em-one"><div><b>6. Prepared by (Communications Unit Leader):</b><p>Name: {p.preparedBy} <span className="em-sign">Signature:</span></p></div></div>
    <div className="em-blocks"><div><b>ICS 205</b></div><div><b>IAP Page {p.page || '_____'}</b></div><div><b>Date/Time:</b> {date(p.preparedAt)} {z(p.preparedAt)}</div></div>
    <p className="em-small">Made with HamRadioIntel from the ICS 205 layout. Not issued by FEMA. Check that every channel is allowed by your licence.</p>
    {situation ? <div className="em-situation">
      <h1>SITUATION AS KNOWN AT {hm(now)} ({utc(now)})</h1>
      <div className="em-columns">
        <section><h2>Weather alerts</h2>{w ? <><p>{alertsLine(w, now, hm).line}</p>{w.alerts?.map((a) => <p key={a.id}><b>{a.event}</b> ({a.severity}) {a.end === null ? '' : a.overdue ? 'Update was due ' + hm(a.end) + '. Not received.' : 'until ' + hm(a.end)}. {a.headline}</p>)}</> : <p>Not available.</p>}</section>
        <section><h2>Forecast</h2>{w?.blocks?.length ? <><p>As of {hm(w.forecastAt!)}.</p>{w.blocks.map((b) => <p key={b.start}>From {hm(b.start)}: {b.low} to {b.high} °{b.unit}, wind to {b.wind ?? '?'} mph, rain or snow {b.rain === null ? 'not known' : b.rain + '%'}, {b.words}</p>)}</> : <p>Not available.</p>}{w?.transmitter ? <p>NOAA Weather Radio: {w.transmitter}</p> : null}</section>
        <section><h2>Status, set by the operator</h2>{(Object.keys(BOARD) as BoardKey[]).map((k) => <p key={k}>{BOARD[k]}: <b>{BOARD_STATES[st.board[k].state]}</b> {st.board[k].note} {st.board[k].at ? '(set ' + hm(st.board[k].at!) + ')' : '(not set)'}</p>)}<p>Internet at the station computer: {internetText(st)}</p></section>
        <section><h2>Nets</h2>{st.netsProblem ? <p>Not available.</p> : st.nets.length ? st.nets.slice(0, 12).map((n) => <p key={n.id}><b>{n.name}</b> {[netTime(n, now), n.hz ? fourDecimals(n.hz) + ' MHz' : '', n.mode, n.tone && 'tone ' + n.tone, n.repeater].filter(Boolean).join(', ')}</p>) : <p>None listed.</p>}</section>
        <section><h2>Repeaters</h2>{reps ? <><p>As of {hm(repeaters!.at!)}. Volunteer list from hearham.com. Not checked, and not meant for life-and-death use.</p>{reps.map((x) => <p key={x.id}><b>{x.call}</b> {fourDecimals(Math.round(x.outMhz * 1e6))}, input {fourDecimals(Math.round(x.inMhz * 1e6))}, {x.tone ? 'tone ' + x.tone : 'no tone listed'}, {x.city}, {Math.round(x.km)} km, {x.mark ? OUTCOME_WORDS[x.mark.outcome] : WORDS[x.result]}</p>)}</> : <p>Not available.</p>}</section>
        <section><h2>Simplex range, {band === '2m' ? '2 m' : '70 cm'}</h2>{simplex ? <><p className="em-dirs">{simplex.reachKm.map((km, k) => <span key={k}><b>{DIRECTIONS[k]}</b> {rangeText(km)}</span>)}</p><p>{simplexNote(simplex)}</p></> : <p>Not available.</p>}</section>
      </div>
      <p className="em-small">Sources: National Weather Service; hearham.com; terrain from Mapzen/Tilezen, USGS and others. Planning aid only. Estimates and volunteer listings can be wrong. Follow official warnings.</p>
    </div> : null}
  </div>;
}
