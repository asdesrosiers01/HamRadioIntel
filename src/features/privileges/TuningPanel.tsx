import type { Settings } from '../../../shared/features/privileges.ts';
import { CHOOSE_CLASS, LICENCES, RULES, SIXTY, TABLE, fmRanges, has60, type Range } from '../../../shared/privileges.ts';
import { useSection, useStore } from '../../store.ts';

const mhz = (hz: number) => (hz / 1e6).toFixed(4).replace(/0$/, '');
const show = (list: readonly Range[]) => (list.length ? list.map(([lo, hi]) => <div key={lo}>{mhz(lo)}-{mhz(hi)}</div>) : 'None');
const dials = (list: number[]) => list.map((hz) => (hz / 1e3).toFixed(1)).join(', ');

export function TuningPanel() {
  const { licence } = useSection<Settings>('privileges') ?? { licence: 'none' };
  const allowed = useStore((s) => !!s.station?.integrations.rigctld.allowTune);
  return <section><h2>Tuning</h2>
    <p>{allowed ? 'The map may tune your radio.' : 'Tuning from the map is off.'} Licence class: {licence === 'none' ? 'not chosen' : LICENCES[licence]}.</p>
    {licence === 'none' ? (allowed ? <p className="err">{CHOOSE_CLASS}</p> : null) : <>
      <div className="scroll"><table className="plain priv-table"><caption>What the map may tune, in MHz. The whole signal must fit.</caption>
        <thead><tr><th>Band</th><th>CW</th><th>Data</th><th>Voice</th></tr></thead>
        <tbody>{TABLE[licence].map((b) => <tr key={b.band}><th scope="row">{b.band}</th><td>{show(b.cw)}</td><td>{show(b.data)}</td><td>{show(b.phone)}</td></tr>)}
          {has60(licence) ? <tr><th scope="row">60 m</th><td>{show([SIXTY.band])}</td><td>{show([SIXTY.band])}</td><td>{show([SIXTY.band])}</td></tr> : null}</tbody></table></div>
      {has60(licence) ? <><p className="dim">60 m band: {SIXTY.bandNote} USB only.</p>
        <p className="dim">60 m channels, exact dial in kHz: USB voice and data {dials(SIXTY.usbDials)}; CW {dials(SIXTY.cwDials)}. {SIXTY.channelNote}</p></>
        : <p className="dim">Below 30 MHz, voice is SSB only and power is limited to 200 W.</p>}
      <p className="dim">FM only at {fmRanges(licence).map(([lo, hi]) => mhz(lo) + '-' + mhz(hi)).join(', ')} MHz.</p>
    </>}
    <p className="dim">US rules as of {RULES.date}: {RULES.sources.map(([name, url], i) => <span key={url}>{i ? '; ' : ''}<a href={url} target="_blank" rel="noopener noreferrer">{name}</a></span>)}.</p>
  </section>;
}
