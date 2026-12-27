import { useEffect } from 'react';
import type { Received, Settings } from '../../../shared/features/logging.ts';
import { ago } from '../../map/kit.ts';
import { onLive, useApi, useSection, useStore } from '../../store.ts';
import './style.css';

export function LoggingPanel() {
  const { data, error, reload } = useApi<{ links: Received[] }>('logging', 15);
  const settings = useSection<Settings>('logging');
  const wsjtxPort = useStore((s) => s.station?.integrations.wsjtx.port) ?? 2237;
  useEffect(() => {
    const ends = ['log', 'config', 'open'].map((e) => onLive(e, reload));
    return () => ends.forEach((end) => end());
  }, [reload]);
  const setup: Record<string, string[]> = {
    'WSJT-X': [
      'WSJT-X: Settings, Reporting, UDP Server 127.0.0.1, port ' + wsjtxPort + '.',
      'JTDX: Settings, Reporting, Primary UDP Server 127.0.0.1, port ' + wsjtxPort + '. Leave Accept UDP requests off.',
      'If N1MM or another program also uses port ' + wsjtxPort + ': Set the same multicast group, such as 239.0.0.1, in every program.',
    ],
    'N1MM Logger+': ['N1MM: Config, Configure Ports, Broadcast Data. Tick Contacts and enter 127.0.0.1:' + (settings?.n1mmPort ?? 12060) + '.'],
    N3FJP: ['N3FJP: Settings, Application Program Interface, tick TCP API Enabled. Port ' + (settings?.n3fjpPort ?? 1100) + '.'],
  };
  if (!data?.links.length && !error) return null;
  return <section className="logging"><h2>Logging</h2>
    {error ? <p className="err">Could not read the logging links: {error}</p> : null}
    {data?.links.map((l) => <div key={l.name}>
      <h3>{l.name === 'WSJT-X' ? 'WSJT-X and JTDX' : l.name}</h3>
      {l.last ? <p>{l.last.call}{[l.last.band, l.last.mode].filter(Boolean).map((x) => ' ' + x)}, {ago(l.last.time)}. Received since start: {l.count}.</p>
        : <><p>No contacts received yet.</p>{setup[l.name]?.map((t) => <p key={t} className="dim">{t}</p>)}</>}
      {l.ignored ? <p className="dim">Messages that could not be read: {l.ignored}</p> : null}
      {l.error ? <p className="err">{l.error}</p> : null}
    </div>)}
  </section>;
}
