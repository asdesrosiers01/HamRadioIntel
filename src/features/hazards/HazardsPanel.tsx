import { useEffect } from 'react';
import { distanceKm, type LatLon } from '../../../shared/geo.ts';
import { MILE, lightningLine, type HeatReply, type LightningReply, type Settings, type SmokeReply } from '../../../shared/features/hazards.ts';
import { ago } from '../../map/kit.ts';
import { useApi, useNow, useSection, useStore } from '../../store.ts';
import './style.css';

const MILES = 100;
/** Roughly the area of the heat spot file: the contiguous United States and Hawaii. */
const hasHeatData = (p: LatLon) => (p.lat > 24 && p.lat < 50 && p.lon > -125.5 && p.lon < -66) || (p.lat > 18 && p.lat < 23 && p.lon > -161 && p.lon < -154);
const Failed = ({ name, error }: { name: string; error: string }) => <p className="err">{name}: could not be checked ({error})</p>;

export function HazardsPanel() {
  const s = useSection<Settings>('hazards');
  const here = useStore((x) => x.station);
  const lightning = useApi<LightningReply>('hazards/lightning', 300);
  const smoke = useApi<SmokeReply>('hazards/smoke', 1800);
  const heat = useApi<HeatReply>('hazards/heat', 3600);
  const now = useNow(60000);
  useEffect(() => { lightning.reload(); heat.reload(); }, [s, here?.lat, here?.lon]);
  if (!here || !s) return null;
  const l = lightning.data;
  const near = heat.data?.spots.filter((x) => distanceKm(here, x) <= MILES * MILE).length;
  return <section className="hazards">
    <h2>Hazards near you</h2>
    {lightning.error ? <Failed name="Lightning" error={lightning.error} />
      : l ? <p className={l.state === 'unknown' ? 'err' : l.near ? 'near' : undefined}>{lightningLine(l, s.miles, now)}</p> : <p className="dim">Lightning: checking…</p>}
    {smoke.error ? <Failed name="Forecast smoke" error={smoke.error} />
      : smoke.data ? <p>Forecast smoke: issued {ago(smoke.data.issued)}. Turn on its layer to see it.</p> : <p className="dim">Forecast smoke: checking…</p>}
    {!hasHeatData(here) ? <p>Satellite heat spots: the data covers only the contiguous United States and Hawaii.</p>
      : heat.error ? <Failed name="Satellite heat spots" error={heat.error} />
      : heat.data ? <p>Satellite heat spots within {MILES} miles: {near} in the last {s.heatHours} h. Newest data {ago(heat.data.newest)}.{heat.data.stale ? ' It could not be refreshed.' : ''}</p>
      : <p className="dim">Satellite heat spots: checking…</p>}
    <p>Power outages: no open live source was found. See <a href="https://poweroutage.us" target="_blank" rel="noopener noreferrer">PowerOutage.us</a>.</p>
  </section>;
}
