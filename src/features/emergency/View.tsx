// The emergency view: six cards on one screen, and the printed pages behind them.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BOARD, BOARD_STATES, DIRECTIONS, FIELD, alertsLine, fourDecimals, isAnalog, netRow, planWarnings, repeaterRow, type BoardKey, type EmergencyState, type FieldKind, type NetLine, type Plan, type PlanRow, type Repeaters, type Simplex, type Weather } from '../../../shared/emergency.ts';
import type { Settings } from '../../../shared/features/emergency.ts';
import { OUTCOME_WORDS, WORDS, type ReachItem } from '../../../shared/reach.ts';
import { Seg } from '../../panels/Conditions.tsx';
import { send, useApi, useNow, useSection, useStore } from '../../store.ts';
import { PlanEditor } from './PlanEditor.tsx';
import { PrintPlan } from './PrintPlan.tsx';
import { age, hm, miles, useCard, utc, type Held } from './use.ts';

const id = () => Math.random().toString(36).slice(2, 12);
const nextCh = (rows: PlanRow[]) => String(Math.max(0, ...rows.map((r) => Number(r.ch) || 0)) + 1);
export const netTime = (n: NetLine, now: number) => (n.start === null ? 'When activated' : n.start <= now ? 'On now, until ' + hm(n.end!) + ' (' + utc(n.end!) + ')' : hm(n.start) + ' (' + utc(n.start) + ')');
export const rangeText = (km: number) => (km === 0 ? 'under 1 km' : km >= 100 ? '100 km or more' : km + ' km (' + miles(km) + ' mi)');
export const simplexNote = (s: Simplex) => [s.baseW + ' W into an antenna ' + s.antennaM + ' m up; other station ' + FIELD[s.field].name + ', 2 m above ground.', s.antennaAssumed ? 'You have entered no VHF antenna, so ' + s.antennaM + ' m is assumed.' : '', s.radioAssumed ? 'You have entered no VHF/UHF radio under 100 W, so ' + s.baseW + ' W is assumed.' : '', 'Terrain estimate, never compared with measured signals. Hills can still block spots inside this distance.'].filter(Boolean).join(' ');

function Part({ title, note, bad, children, more }: { title: string; note?: string; bad?: boolean; children: ReactNode; more?: ReactNode }) {
  return <section className="em-card" aria-label={title}><div className="row"><h2>{title}</h2>{more}</div>{note ? <p className={bad ? 'err' : 'dim'}>{note}</p> : null}<div className="em-body" tabIndex={0} role="group" aria-label={title + ' details'}>{children}</div></section>;
}
const worse = (h: Held<unknown>) => !!h.card && ['old', 'failed'].includes(h.card.state);

function WeatherCard({ h, now }: { h: Held<Weather>; now: number }) {
  const w = h.card?.data;
  if (!w) return <Part title="Weather" note={age(h.card)} bad={worse(h)}><p className="dim">{h.card?.state === 'failed' ? 'Listen to NOAA Weather Radio.' : ''}</p></Part>;
  const a = alertsLine(w, now, hm);
  return <Part title="Weather" note={a.line} bad={!a.clear && /could not/.test(a.line)}>
    {w.alerts?.length ? <ul className="alerts">{w.alerts.map((x) => <li key={x.id} className={/Extreme|Severe/.test(x.severity) ? 'alert urgent' : 'alert'}>
      <b>{x.event}</b><p>{x.end === null ? 'No end given' : x.overdue ? 'Update was due ' + hm(x.end) + '. Not received.' : x.end <= now ? 'Ended ' + hm(x.end) : 'Until ' + hm(x.end)}. {x.severity}.</p>
      <details><summary>Details</summary><p>{x.headline}</p>{x.instruction ? <p className="em-text">{x.instruction}</p> : null}<p className="dim">{x.area}</p></details></li>)}</ul> : null}
    {w.blocks?.length ? <table className="plain"><caption>Forecast, {w.forecastStale ? 'old: from ' : 'checked '}{hm(w.forecastAt!)}</caption><thead><tr><th scope="col">From</th><th scope="col">Temp</th><th scope="col">Wind to</th><th scope="col">Rain or snow</th><th scope="col">Sky</th></tr></thead>
      <tbody>{w.blocks.map((b) => <tr key={b.start}><td>{hm(b.start)}</td><td>{b.low === b.high ? b.low : b.low + ' to ' + b.high} °{b.unit}</td><td>{b.wind === null ? 'n/a' : b.wind + ' mph'}</td><td>{b.rain === null ? 'not known' : b.rain + '%'}</td><td>{b.words}</td></tr>)}</tbody></table>
      : w.blocks ? <p className="err">The stored forecast has run out.</p> : null}
    {w.problems.map((p) => <p className="err" key={p}>{p}.</p>)}
    <p>{w.transmitter ? 'NOAA Weather Radio: ' + w.transmitter + '. ' : ''}<a href="https://www.weather.gov/nwr/" target="_blank" rel="noopener noreferrer">Weather radio stations</a></p>
    {w.zonesTyped ? null : <p className="dim">Zones come from your rounded location and can be the neighbouring county. Check them under Setup, Severe weather.</p>}
    <p className="dim">Source: National Weather Service.</p>
  </Part>;
}

function BoardRow({ k, line, now, save }: { k: BoardKey; line: EmergencyState['board'][BoardKey]; now: number; save: (body: object) => void }) {
  const [note, setNote] = useState(line.note);
  useEffect(() => setNote(line.note), [line.note]);
  const hours = line.at ? (now - line.at) / 3600000 : 0;
  return <li><span>{BOARD[k]}</span>
    <select aria-label={BOARD[k]} value={line.state} onChange={(e) => save({ key: k, state: e.target.value, note })}>{Object.entries(BOARD_STATES).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
    <input aria-label={'Note on ' + BOARD[k].toLowerCase()} placeholder="Note" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => { if (note.trim() !== line.note) save({ key: k, state: line.state, note }); }} />
    <small className={hours > 6 ? 'err' : ''}>{line.at ? 'Set ' + hm(line.at) + (hours > 6 ? '. Check again' : '') : 'Not set'}</small></li>;
}
export const internetText = (s: EmergencyState) => (s.internet.state === 'working' ? 'working at ' + hm(s.internet.at!) : s.internet.state === 'down' ? 'not working' : 'not known');

function RepeaterCard({ h, add }: { h: Held<Repeaters>; add: (make: (id: string) => PlanRow) => void }) {
  const [digital, setDigital] = useState(false);
  const [all, setAll] = useState(false);
  const d = h.card?.data;
  const list = d?.items.filter((x) => digital || isAnalog(x.mode)) ?? [];
  const word = (x: ReachItem) => (x.mark ? OUTCOME_WORDS[x.mark.outcome] : WORDS[x.result]);
  return <Part title="Repeaters" note={!d && (!h.card || h.card.state === 'loading') ? 'Reading the list and terrain. The first time can take a minute or more.' : age(h.card, 'List from')} bad={worse(h)} more={d ? <label className="check"><input type="checkbox" checked={digital} onChange={(e) => setDigital(e.target.checked)} />Show digital</label> : null}>
    {d ? <>
      <p>Volunteer list from hearham.com. Not checked, and not meant for life-and-death use. Listen before you rely on one.</p>
      {d.missingTerrain ? <p className="err">Some terrain is missing, so some are not calculated.</p> : null}
      {list.length ? <ul className="em-list">{(all ? list : list.slice(0, 12)).map((x) => <li key={x.id}><div><b>{x.call}</b> {x.outMhz.toFixed(4)} {x.inMhz > x.outMhz ? '+' : '-'}{Math.abs(x.inMhz - x.outMhz).toFixed(2).replace(/0$/, '')} {x.tone ? 'tone ' + x.tone : 'no tone listed'}<small>{[isAnalog(x.mode) && !/\//.test(x.mode) ? '' : x.mode, x.city, rangeText(Math.round(x.km)), word(x), x.restriction, x.also.length ? 'also listed as ' + x.also.join(', ') : ''].filter(Boolean).join(', ')}</small></div>
        <button type="button" aria-label={'Add ' + x.call + ' ' + x.outMhz.toFixed(3) + ' to the plan'} onClick={() => add((i) => repeaterRow(i, x))}>Add</button></li>)}</ul> : <p>None listed within {d.radiusKm} km.</p>}
      {list.length > 12 ? <button type="button" onClick={() => setAll(!all)}>{all ? 'Show fewer' : 'Show all ' + list.length}</button> : null}
      <p className="dim">{d.assumed.join(' ')} Estimates from terrain, never compared with contacts on the air.</p></> : null}
  </Part>;
}

function Rose({ s }: { s: Simplex }) {
  const far = Math.max(5, ...s.reachKm);
  const step = far > 50 ? 25 : far > 20 ? 10 : 5;
  const scale = 78 / far;
  const xy = (deg: number, r: number) => [100 + r * Math.sin((deg * Math.PI) / 180), 100 - r * Math.cos((deg * Math.PI) / 180)].map((v) => v.toFixed(1)).join(',');
  return <svg viewBox="0 0 200 200" className="em-rose" role="img" aria-label="Range by direction, north up. The same figures follow as a table.">
    {Array.from({ length: Math.floor(far / step) }, (_, i) => (i + 1) * step).map((km) => <g key={km}><circle cx="100" cy="100" r={km * scale} fill="none" stroke="currentColor" opacity="0.35" /><text x="102" y={100 - km * scale - 2} fontSize="9" fill="currentColor">{km} km</text></g>)}
    {s.reachKm.map((km, k) => (km ? <path key={k} d={'M100,100 L' + xy(k * 22.5 - 10, km * scale) + ' A' + km * scale + ',' + km * scale + ' 0 0 1 ' + xy(k * 22.5 + 10, km * scale) + ' Z'} className="em-wedge" /> : null))}
    {['N', 'E', 'S', 'W'].map((d, i) => <text key={d} x={100 + 93 * Math.sin((i * Math.PI) / 2)} y={104 - 93 * Math.cos((i * Math.PI) / 2)} fontSize="12" fill="currentColor" textAnchor="middle">{d}</text>)}
  </svg>;
}

export function View({ close }: { close: () => void }) {
  const now = useNow(1000);
  const call = useStore((s) => (s.configured ? s.station?.callsign : '')) ?? '';
  const set = useSection<Settings>('emergency');
  const [band, setBand] = useState<string>(set.band);
  const [field, setField] = useState<FieldKind>(set.field);
  const state = useApi<EmergencyState>('emergency/state', 30);
  const [own, setOwn] = useState<{ s: EmergencyState; over: EmergencyState | null } | null>(null);
  // The answer to a change of our own counts until the next reading.
  const st = own && own.over === state.data ? own.s : state.data;
  const weather = useCard<Weather>('emergency/weather', 180);
  const repeaters = useCard<Repeaters>('emergency/repeaters', 3600);
  const simplex = useCard<Simplex>('emergency/simplex?band=' + band + '&field=' + field, 0);
  const [draft, setDraft] = useState<Plan | null>(null);
  const [msg, setMsg] = useState('');
  const [getting, setGetting] = useState(false);
  const [situation, setSituation] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  // Also when the editor closes, because the button that had the keyboard is gone.
  const editing = !!draft;
  useEffect(() => { if (!editing) box.current?.focus(); }, [editing]);
  useEffect(() => { const f = () => state.reload(); addEventListener('focus', f); return () => removeEventListener('focus', f); }, [state.reload]);
  const act = async (path: string, method: 'PUT' | 'POST', body: object, done = '') => {
    try { const s = await send('emergency/' + path, method, body) as EmergencyState; setOwn({ s, over: state.data }); setMsg(done); return true; } catch (e: any) { setMsg(e.message); if (/another page/.test(e.message)) state.reload(); return false; }
  };
  const add = (make: (id: string) => PlanRow) => { if (st) void act('plan', 'PUT', { rev: st.rev, plan: { ...st.plan, rows: [...st.plan.rows, { ...make(id()), ch: nextCh(st.plan.rows) }] } }, 'Added to the plan.'); };
  const prepare = async () => {
    setGetting(true); setMsg('Getting ready. This can take a few minutes.');
    try {
      const { items } = await send('emergency/prepare', 'POST', {}) as { items: { name: string; ok: boolean; text: string }[] };
      const [yes, no] = [items.filter((x) => x.ok), items.filter((x) => !x.ok)];
      setMsg([yes.length ? 'Stored: ' + yes.map((x) => x.name + ' (' + x.text + ')').join(', ') + '.' : '', no.length ? 'Not ready: ' + no.map((x) => x.name + ' (' + x.text.replace(/\.$/, '') + ')').join(', ') + '.' : '', 'The background map is not stored. Print the plan too, and repeat this every month.'].filter(Boolean).join(' '));
      weather.reload(); repeaters.reload(); simplex.reload();
    } catch (e: any) { setMsg(e.message); }
    setGetting(false);
  };
  const s = simplex.card?.data;
  const warnings = st ? planWarnings(st.plan, now) : [];
  return <>
    <div className="em-view" role="dialog" aria-modal="true" aria-label="Emergency view" ref={box} tabIndex={-1}
      onKeyDown={(e) => { if (e.key !== 'Escape' || draft) return; e.stopPropagation(); const t = e.target as HTMLElement; if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) && (t as HTMLInputElement).type !== 'checkbox') box.current?.focus(); else close(); }}>
      <header><h1>Emergency{call ? <span>{call}</span> : null}</h1>
        <div className="clock"><b>{new Date(now).toISOString().slice(11, 19)}</b><span>UTC</span></div><div className="clock"><b>{new Date(now).toLocaleTimeString('en-GB')}</b><span>Local</span></div><span className="em-gap" />
        <button type="button" disabled={getting} onClick={prepare}>Get ready for offline</button>
        <label className="check"><input type="checkbox" checked={situation} onChange={(e) => setSituation(e.target.checked)} />Add a situation page</label>
        <button type="button" disabled={!st} onClick={() => { if (draft) setMsg('Save the plan first.'); else print(); }}>Print</button><button type="button" onClick={() => { if (draft) setMsg('Save the plan first, or cancel your changes.'); else close(); }}>Close</button></header>
      {state.error ? <p className="em-banner" role="alert">The program is not answering. What you see is from before.</p> : null}
      {st?.damaged ? <p className="em-banner">{st.damaged}</p> : null}
      <p className="em-msg" role="status">{msg}{msg ? <button type="button" aria-label="Clear message" onClick={() => setMsg('')}>×</button> : null}</p>
      {draft && st ? <PlanEditor plan={draft} message={msg} save={async (plan) => { const ok = await act('plan', 'PUT', { rev: st.rev, plan }, 'Plan saved.'); if (ok) setDraft(null); return ok; }} cancel={() => { setDraft(null); setMsg(''); }} /> : <div className="em-cards">
        <WeatherCard h={weather} now={now} />
        <Part title="Outages">{st ? <>
          <ul className="em-board">{(Object.keys(BOARD) as BoardKey[]).map((k) => <BoardRow key={k} k={k} line={st.board[k]} now={now} save={(b) => void act('board', 'PUT', b)} />)}</ul>
          <p>Internet at the station computer: <b>{internetText(st)}</b></p>
          {set.outageUrl ? <p><a href={set.outageUrl} target="_blank" rel="noopener noreferrer">Open outage map</a></p> : <p className="dim">You can add your power company's outage map under Setup, Emergency view.</p>}
          <p className="dim">You set these. No outage service is connected.</p></> : <p className="dim">Loading…</p>}</Part>
        <Part title="Nets">{!st ? <p className="dim">Loading…</p> : st.netsProblem ? <p className="err">{st.netsProblem}</p> : st.nets.length ? <><ul className="em-list">{st.nets.map((n) => <li key={n.id}><div><b>{n.name}</b><small>{[netTime(n, now), n.hz ? fourDecimals(n.hz) + ' MHz' : '', n.mode, n.tone ? 'tone ' + n.tone : '', n.repeater].filter(Boolean).join(', ')}</small></div><button type="button" aria-label={'Add ' + n.name + ' to the plan'} onClick={() => add((i) => netRow(i, n))}>Add</button></li>)}</ul><p className="dim">By your own schedule. The program cannot know whether a net is on the air.</p></> : <p>No nets listed. Add your nets under Nets.</p>}</Part>
        <RepeaterCard h={repeaters} add={add} />
        <Part title="Simplex range" note={s ? undefined : age(simplex.card)} bad={worse(simplex)} more={<Seg label="Band" value={band === '2m' ? '2 m' : '70 cm'} options={['2 m', '70 cm']} onChange={(v) => setBand(v === '2 m' ? '2m' : '70cm')} />}>
          <label className="field"><span>The other station uses</span><select value={field} onChange={(e) => setField(e.target.value as FieldKind)}>{Object.entries(FIELD).map(([k, f]) => <option key={k} value={k}>{f.name}</option>)}</select></label>
          {s ? <><Rose s={s} /><ul className="em-range">{s.reachKm.map((km, k) => <li key={k}><b>{DIRECTIONS[k]}</b> {rangeText(km)}</li>)}</ul><p className="dim">{simplexNote(s)} Terrain: Mapzen/Tilezen, USGS and others.</p></> : null}</Part>
        <Part title="Radio plan">{st ? <>
          <p><b>{st.plan.incident || 'No name yet'}</b><br />{st.plan.rows.length} {st.plan.rows.length === 1 ? 'channel' : 'channels'}, {st.plan.from.replace('T', ' ')} to {st.plan.to.replace('T', ' ')}</p>
          <ul className="em-list">{st.plan.rows.map((r, i) => <li key={r.id}><div><b>{r.ch || i + 1}</b> {r.name || 'No name'}<small>{[r.rxHz !== null ? 'RX ' + fourDecimals(r.rxHz) : '', r.txHz !== null ? 'TX ' + fourDecimals(r.txHz) : r.txUnknown ? 'TX unknown' : 'RX only', r.txTone].filter(Boolean).join(', ')}</small></div></li>)}</ul>
          {warnings.length ? <ul className="em-warn">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul> : null}
          <div className="buttons"><button type="button" className="primary" onClick={() => { setMsg(''); setDraft(st.plan); }}>Edit</button><button type="button" onClick={() => void act('plan/new', 'POST', { rev: st.rev }, 'New plan started. The one before is kept.')}>New plan</button>{st.hasPrevious ? <button type="button" onClick={() => void act('plan/swap', 'POST', { rev: st.rev }, 'The other plan is shown. Press again to go back.')}>Previous plan</button> : null}</div>
          <p className="dim">Check that every channel is allowed by your licence. No warning does not mean permitted.</p></> : <p className="dim">Loading…</p>}</Part>
      </div>}
      <footer className="dim">Planning aid only. Estimates and volunteer listings can be wrong. Follow official warnings. This view never transmits and never tunes a radio.</footer>
    </div>
    {st ? <PrintPlan st={st} now={now} weather={weather.card} repeaters={repeaters.card} simplex={s ?? null} band={band} situation={situation} /> : null}
  </>;
}
