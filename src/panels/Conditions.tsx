import { useState } from 'react';
import { HF_BANDS, MODES, type Mode } from '../../shared/bands.ts';
import { TEST_SKILL, skillWord } from '../../shared/propagation.ts';
import { setState, useApi, useStore } from '../store.ts';
import { Age } from './Age.tsx';

const RAMP = ['#0e3d7e', '#1757ac', '#2370cd', '#338ced', '#84b9f3', '#cce3fd'];
const STEPS = [5, 10, 20, 35, 50, 65];
/** Chance 0-100 as one blue ramp; under 5% recedes into the panel. Steps are uneven because honest chances are mostly low. */
export const heat = (p: number) => (p < STEPS[0] ? { background: 'transparent', color: 'var(--ink3)' } : { background: RAMP[STEPS.findLastIndex((x) => p >= x)], color: p >= 35 ? '#0b0b0b' : '#ffffff' });
const kpWord = (k: number) => (k >= 5 ? 'Storm' : k >= 4 ? 'Active' : k >= 3 ? 'Unsettled' : 'Quiet');

function Tile({ label, value, unit, note }: { label: string; value: string | number | null; unit?: string; note?: string }) {
  return <div className="tile"><span>{label}</span><b>{value ?? 'n/a'}{value !== null && unit ? <small> {unit}</small> : null}</b>{note ? <em>{note}</em> : null}</div>;
}

/** The hourly chart in words: the best hour of each band. */
const dayWords = (d: any, region: number) => d.bands.map((b: string, i: number) => {
  const best = d.hours.reduce((a: any, h: any) => (h.ft8[i][region] > a.ft8[i][region] ? h : a));
  const p = best.ft8[i][region];
  return b + (p < STEPS[0] ? ' stays under ' + STEPS[0] + '%' : ' is best at ' + new Date(best.t).toISOString().slice(11, 16) + ' UTC, ' + p + '%');
}).join('; ') + '.';

export function Conditions() {
  const mode = useStore((s) => s.mode);
  const band = useStore((s) => s.band);
  const [region, setRegion] = useState('EU');
  const solar = useApi('solar', 120);
  const o = useApi('prop/outlook', 300);
  const duct = useApi('ducting', 1800);
  const aurora = useApi('aurora', 300);
  const s = solar.data;
  const d = o.data;
  const ri = d ? Math.max(0, d.regions.findIndex((r: any) => r.id === region)) : 0;
  const best: { b: string; r: string; p: number }[] = d
    ? d.regions.map((r: any, i: number) => { const col = d.now[mode].map((row: number[]) => row[i]); const p = Math.max(...col); return { b: d.bands[col.indexOf(p)], r: r.name, p }; }).filter((x: any) => x.p >= 30)
    : [];
  return (
    <div className="stack">
      <section>
        <div className="row"><h2>HF now <Age late={o.late} feed={['NOAA 10.7 cm flux', 'NOAA Kp', 'KC2G / GIRO ionosondes']} /></h2><Seg value={mode} options={Object.keys(MODES).filter((m) => m !== 'WSPR')} onChange={(m) => setState({ mode: m as Mode })} label="Mode" /></div>
        {o.error && !d ? <p className="err">{o.error}</p> : !d ? <p className="dim">Working out paths from your station…</p> : <>
          <p>{best.length ? 'Best bets: ' + best.map((x) => x.r + ' on ' + x.b).join(', ') + '.' : 'No region reaches a 30% chance in this mode right now.'}</p>
          <div className="scroll"><table className="matrix">
            <caption>Chance (%) that one home station there, picked at random, copies {d.watts} W {mode}</caption>
            <thead><tr><th />{d.regions.map((r: any) => <th key={r.id} title={r.name}><button className={r.id === region ? 'on' : ''} onClick={() => setRegion(r.id)}>{r.id}</button></th>)}<th className="record" title="How well this band's forecast did in tests against real reports">Test</th></tr></thead>
            <tbody>{d.bands.map((b: string, i: number) => <tr key={b}><th><button className={b === band ? 'on' : ''} onClick={() => setState({ band: b })}>{b}</button></th>
              {d.now[mode][i].map((p: number, j: number) => <td key={j} style={heat(p)} title={b + ' to ' + d.regions[j].name + ': ' + p + '%'}>{p}</td>)}<td className="record" title={'Test skill ' + TEST_SKILL[b] + ' (0 is chance, 1 is perfect)'}>{skillWord(TEST_SKILL[b])}</td></tr>)}</tbody>
          </table></div>
          <h3>Next 24 hours to {d.regions[ri].name}, FT8</h3>
          <div className="day" role="img" aria-label={'Hourly FT8 outlook to ' + d.regions[ri].name + '. ' + dayWords(d, ri)}>
            {d.bands.map((b: string, i: number) => <div key={b} className="dayrow"><span>{b}</span>{d.hours.map((h: any) => { const p = h.ft8[i][ri]; return <i key={h.t} style={{ background: p < STEPS[0] ? 'var(--line)' : heat(p).background }} title={b + ' at ' + new Date(h.t).toISOString().slice(11, 16) + ' UTC: ' + p + '%'} />; })}</div>)}
            <div className="dayrow axis"><span>UTC</span>{d.hours.map((h: any, i: number) => <i key={h.t}>{i % 4 === 0 ? new Date(h.t).toISOString().slice(11, 13) : ''}</i>)}</div>
          </div>
          <p className="dim">{d.basisOk ? null : 'No recent solar data or ionosondes could be read, so these numbers are a guess. '}Overhead at your station: foF2 {d.here.fof2.toFixed(1)} MHz, MUF {d.here.muf.toFixed(1)} MHz. Uses {d.soundings} live ionosondes and your {d.antenna}. Later hours lean on climatology. With many stations listening, the chance that someone hears you is higher, and well-equipped ones hear 10 dB or more beyond this. Test is how well each band's forecast matched real reports. SSB chances are the least tested.</p>
        </>}
      </section>
      <section>
        <h2>VHF, UHF and 900 MHz <Age late={[...duct.late, ...aurora.late]} /></h2>
        <dl>
          <dt>Tropospheric bending</dt><dd>{duct.data ? duct.data.summary + (duct.data.here !== null ? ' (' + duct.data.here + ' N/km)' : '') : (duct.error ?? 'Loading…')}</dd>
          <dt>Aurora overhead</dt><dd>{aurora.data ? aurora.data.here + '%' : (aurora.error ?? 'Loading…')}</dd>
          {s?.n0nbh?.vhf.filter((v: any) => /north_america|northern/.test(v.location)).map((v: any) => <Pair key={v.name} k={v.name === 'E-Skip' ? 'Sporadic E, N America' : 'VHF aurora, northern hemisphere'} v={v.condition} />)}
        </dl>
        <p className="dim">Bending affects 2 m, 70 cm and 33 cm alike; the effect grows with frequency. Turn on the ducting layer to see where.</p>
      </section>
      <section>
        <h2>Sun and geomagnetic field <Age late={solar.late} /></h2>
        {solar.error && !s ? <p className="err">{solar.error}</p> : !s ? <p className="dim">Loading…</p> : <>
          <div className="tiles">
            <Tile label="Solar flux" value={s.sfi} note="10.7 cm" />
            <Tile label="Sunspots" value={s.ssn} />
            <Tile label="Kp" value={s.kp} note={s.kp !== null ? kpWord(s.kp) : undefined} />
            <Tile label="A index" value={s.aIndex} />
            <Tile label="X-ray" value={s.xrayClass} />
            <Tile label="Solar wind" value={s.windKms} unit="km/s" />
            <Tile label="Bz" value={s.bz} unit="nT" note={s.bz !== null ? (s.bz < -5 ? 'South: storm fuel' : s.bz < 0 ? 'South' : 'North') : undefined} />
          </div>
          <h3>Kp, last 3 days</h3>
          <Kp rows={s.kpHistory} />
          {s.scales ? <table className="plain" aria-label="NOAA space weather scales"><thead><tr><th>NOAA scale</th>{s.scales.map((x: any, i: number) => <th key={i}>{['Now', 'Today', '+1 day', '+2 days'][i]}</th>)}</tr></thead><tbody>
            <tr><th>Storm (G)</th>{s.scales.map((x: any, i: number) => <td key={i}>G{x.G?.Scale ?? '-'}</td>)}</tr>
            <tr><th>Blackout (R1-R2)</th>{s.scales.map((x: any, i: number) => <td key={i}>{x.R?.Scale !== null && x.R?.Scale !== undefined ? 'R' + x.R.Scale : (x.R?.MinorProb ?? '-') + '%'}</td>)}</tr>
          </tbody></table> : null}
          {s.n0nbh ? <><h3>N0NBH band ratings</h3><table className="plain" aria-label="N0NBH band ratings"><thead><tr><th>Bands</th><th>Day</th><th>Night</th></tr></thead><tbody>
            {[...new Set<string>(s.n0nbh.hf.map((x: any) => x.band))].map((b) => <tr key={b}><th>{b}</th>{['day', 'night'].map((t) => <td key={t}>{s.n0nbh.hf.find((x: any) => x.band === b && x.time === t)?.condition}</td>)}</tr>)}</tbody></table></> : null}
        </>}
      </section>
      <Score />
      {s?.alerts?.length ? <section><h2>Space weather bulletins</h2><ul className="list">{s.alerts.slice(0, 6).map((a: any, i: number) => <li key={i}>{a.title}<small>{new Date(a.time).toISOString().slice(5, 16).replace('T', ' ')} UTC</small></li>)}</ul></section> : null}
    </div>
  );
}
const Pair = ({ k, v }: { k: string; v: string }) => <><dt>{k}</dt><dd>{v}</dd></>;

function Kp({ rows }: { rows: { t: number; kp: number }[] }) {
  const w = 300 / Math.max(1, rows.length);
  return <svg className="kp" viewBox="0 0 322 92" role="img" aria-label="Kp index by three-hour period">
    {[0, 5, 9].map((v) => <g key={v}><line x1="18" x2="320" y1={80 - v * 8} y2={80 - v * 8} className={v === 5 ? 'storm' : ''} /><text x="12" y={83 - v * 8} textAnchor="end">{v}</text></g>)}
    {rows.map((r, i) => <g key={r.t}><rect x={20 + i * w} y={80 - Math.max(0.2, r.kp) * 8} width={w - 2} height={Math.max(0.2, r.kp) * 8} rx="1.5" fill={r.kp >= 5 ? '#e76624' : '#338ced'} />
      <rect x={20 + i * w} y="0" width={w} height="80" fill="transparent"><title>{new Date(r.t).toISOString().slice(5, 16).replace('T', ' ') + ' UTC: Kp ' + r.kp + (r.kp >= 5 ? ' (storm)' : '')}</title></rect></g>)}
    <text x="320" y="91" textAnchor="end">latest</text><text x="20" y="91">3 days ago</text>
  </svg>;
}

function Score() {
  const [open, setOpen] = useState(false);
  const v = useApi(open ? 'prop/validate' : null);
  return <section><details onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
    <summary>How accurate is this forecast?</summary>
    <p className="dim">Scored against the last hour of real WSPR reports for transmitters near you. Skill compares the model with chance: 0 is a coin flip, 1 is perfect. Other stations' antennas and noise are unknown, so 1 is out of reach.</p>
    {v.error ? <p className="err">{v.error}</p> : !v.data ? <p className="dim">Scoring thousands of paths…</p> : <div className="scroll"><table className="plain" aria-label="Forecast against real reports">
      <thead><tr><th>Band</th><th>Skill</th><th /><th>Paths</th><th>Heard and predicted</th><th>Heard, missed</th><th>Predicted, not heard</th><th>SNR error</th></tr></thead>
      <tbody>{v.data.rows.map((r: any) => <tr key={r.band}><th>{r.band}</th><td>{r.skill === null ? '-' : r.skill.toFixed(2)}</td><td>{skillWord(r.skill)}</td><td>{r.paths}</td><td>{r.hit}</td><td>{r.miss}</td><td>{r.falseAlarm}</td><td>{r.rmse === null ? '-' : r.rmse.toFixed(0) + ' dB'}</td></tr>)}</tbody>
    </table></div>}
  </details></section>;
}

export function Seg({ value, options, onChange, label }: { value: string; options: string[]; onChange: (v: string) => void; label: string }) {
  return <div className="seg" role="group" aria-label={label}>{options.map((x) => <button key={x} aria-pressed={x === value} onClick={() => onChange(x)}>{x}</button>)}</div>;
}
export const BANDS = HF_BANDS.map((b) => b.id);
