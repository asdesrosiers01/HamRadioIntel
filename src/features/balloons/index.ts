import type { Map as MlMap } from 'maplibre-gl';
import { heightText, KIND_NAMES, mhzText, phaseText, sourceProblem, type BalloonsReply } from '../../../shared/features/balloons.ts';
import { greatCircle, unwrap } from '../../../shared/geo.ts';
import { ago, counted, dot, lines, ln, pt, range, tag, vector, type F, type Handle } from '../../map/kit.ts';
import { api } from '../../store.ts';
import type { ClientFeature } from '../types.ts';
import { BalloonsPanel } from './BalloonsPanel.tsx';

const COLORS = { climbing: '#4fc3d9', falling: '#f2a33a', landed: '#9c9c9c', other: '#d7dde3' };
const CREDIT = '<a href="https://sondehub.org" target="_blank" rel="noopener noreferrer">SondeHub</a>, <a href="https://creativecommons.org/licenses/by-sa/2.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 2.0</a>';
const k = (v: string) => ['==', ['get', 'k'], v];

/** The map features, and whether SondeHub data is among them. */
export function draw(r: BalloonsReply): { features: F[]; sondehub: boolean } {
  const features = r.balloons.flatMap((b): F[] => {
    const l = b.landing;
    const [lon, lat] = [b.lon, b.lat];
    const d = lines(b.strength === 'possible' && 'May be a balloon', KIND_NAMES[b.kind] + (b.type ? ', ' + b.type : ''), [heightText(b.altM), phaseText(b.phase)].filter(Boolean).join(', '), mhzText(b.mhz), range(b), 'Heard ' + ago(b.time), b.source === 'SondeHub' ? 'SondeHub, CC BY-SA 2.0' : 'APRS');
    return [
      ...(b.track.length > 1 ? [ln(unwrap(b.track.map((p) => [...p] as [number, number])), { k: 'track' })] : []),
      ...(l && b.phase !== 'landed' ? [ln(greatCircle(b, l, 16), { k: 'next' }), pt(l.lon, l.lat, { k: 'landing', t: 'Predicted landing of ' + b.id, d: lines('A prediction. The real place can differ.', l.time ? new Date(l.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null, 'SondeHub, CC BY-SA 2.0') })] : []),
      pt(lon, lat, { k: 'balloon', c: COLORS[b.phase as keyof typeof COLORS] ?? COLORS.other, n: b.id, t: b.id, d }),
    ];
  });
  return { features, sondehub: r.balloons.some((b) => b.source === 'SondeHub') };
}

function make(map: MlMap, id: string): Handle {
  const extra = id + '-credit';
  let gone = false;
  let shown = 0;
  let sources: Partial<BalloonsReply['sources']> = {};
  // The map names the sources of its layers, so the credit is a layer of its own, there only while SondeHub data is.
  const credit = (on: boolean) => {
    if (on === !!map.getSource(extra)) return;
    if (on) {
      map.addSource(extra, { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, attribution: CREDIT });
      map.addLayer({ id: extra, type: 'circle', source: extra }, 'slot-point');
    } else { map.removeLayer(extra); map.removeSource(extra); }
  };
  const line = (kind: string, paint: Record<string, unknown>) => ({ slot: 'line' as const, type: 'line' as const, paint: { 'line-color': COLORS.other, 'line-width': 1.5, 'line-opacity': 0.7, ...paint }, filter: k(kind) });
  const base = vector([
    line('track', {}), line('next', { 'line-dasharray': [2, 2] }),
    { ...dot('rgba(0,0,0,0)', 6, { 'circle-stroke-color': COLORS.other }), filter: k('landing') },
    { ...dot(['get', 'c'], 6), filter: k('balloon') }, { ...tag(['get', 'n'], 4), filter: k('balloon') },
  ], async () => {
    const data = await api<BalloonsReply>('balloons');
    const r = draw(data);
    shown = data.balloons.length;
    sources = data.sources;
    if (!gone) credit(r.sondehub);
    return r.features;
  })(map, id);
  return {
    update: async () => {
      await base.update();
      if (sources.aprs === 'off' && sources.sondehub === 'off') return 'Off. Turn on APRS or SondeHub under Setup.';
      return counted(shown, sourceProblem(sources));
    },
    remove: () => { gone = true; credit(false); base.remove(); },
  };
}

export const feature: ClientFeature = {
  id: 'balloons',
  layers: [{
    id: 'balloons', name: 'Balloons', group: 'Sky', every: 30, sections: ['balloons'], credit: 'APRS; SondeHub, CC BY-SA 2.0', about: 'Weather and amateur balloons, with their track. A dashed line leads to a predicted landing.',
    legend: [{ color: COLORS.climbing, label: 'Climbing' }, { color: COLORS.falling, label: 'Falling' }, { color: COLORS.landed, label: 'Landed' }, { color: COLORS.other, label: 'Level or unknown' }],
    make,
  }],
  panels: [{ slot: 'sky', order: 40, title: 'Balloons', View: BalloonsPanel }],
};
