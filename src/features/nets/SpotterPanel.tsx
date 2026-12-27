// What the National Weather Service says about spotters, in its own words, with our reading set apart.
import type { Settings } from '../../../shared/features/nets.ts';
import type { Outlook, Reading } from '../../../shared/nets.ts';
import { useApi, useSection } from '../../store.ts';

const READING: Record<Reading, string> = {
  likely: 'Spotters are likely to be needed', possible: 'Spotters may be needed', 'not expected': 'Spotters are not expected to be needed',
  'reports wanted': 'Reports are wanted, such as snow or ice measurements', unclear: 'Unclear. Read the text.',
};
const time = (t: number) => new Date(t).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function SpotterPanel() {
  const on = useSection<Settings>('nets')?.spotterOn;
  const { data: o, error } = useApi<Outlook>(on ? 'nets/outlook' : null, 900);
  return <section>
    <h2>Spotter outlook</h2>
    {!on ? <p className="dim">Off. Turn it on under Setup, Nets. It covers the United States only.</p>
      : error ? <p className="err">Could not be checked: {error}</p>
      : !o ? <p className="dim">Loading the outlook…</p>
      : o.state === 'unavailable' ? <p className="err">Could not be checked: {o.reason}</p>
      : o.state !== 'ok' ? <p>{o.reason}</p>
      : o.expires !== null && o.expires <= Date.now() ? <p>The last statement has expired.</p>
      : <>
        <p><b>{READING[o.reading ?? 'unclear']}</b> <small>(as this program reads it)</small></p>
        <blockquote className="nets-quote">{o.text.split(/\n\s*\n/).map((p, i) => <p key={i}>{p}</p>)}</blockquote>
        <small>National Weather Service office {o.office}, {o.product === 'AFD' ? 'whole office area (your zone is ' + o.zone + ')' : 'zone ' + o.zone}. Issued {time(o.issued!)}.{o.product === 'HWO' ? ' Valid until ' + time(o.expires!) + '.' : ''}</small>
        {o.reason ? <p className="err">{o.reason}</p> : null}
        <a href={o.url} target="_blank" rel="noopener noreferrer">Full text</a>
      </>}
    <p className="dim">This is a forecast from the National Weather Service. It does not show that a net is on the air. Follow your local SKYWARN or ARES leaders.</p>
  </section>;
}
