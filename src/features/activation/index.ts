import { HF_BANDS, MODES } from '../../../shared/bands.ts';
import { reliability } from '../../../shared/propagation.ts';
import type { ParksReply } from '../../../shared/activation.ts';
import type { Grid } from '../../../shared/types.ts';
import { dot, gridLayer, lines, pt, range, tag, vector } from '../../map/kit.ts';
import { ramp } from '../../map/overlay.ts';
import { api, getState } from '../../store.ts';
import type { ClientFeature } from '../types.ts';
import { Planner, parkLink } from './Planner.tsx';
import { getTarget } from './state.ts';

export const feature: ClientFeature = {
  id: 'activation',
  panels: [{ slot: 'spots', order: 50, title: 'Plan a park activation', View: Planner }],
  layers: [
    { id: 'actparks', name: 'Parks near me', group: 'On the air', sections: ['activation'], credit: 'Parks on the Air (pota.app)', about: 'Parks from the list you loaded under Spots, Plan a park activation. At most the 200 nearest. A pin is one point, not the boundary.',
      make: vector([dot('#7bd389', 5), tag(['get', 'n'], 8)], async () => {
        const r = await api<ParksReply>('activation/parks?limit=200');
        return { off: r.at ? undefined : 'Load the park list under Spots', features: r.parks.map((p) => pt(p.lon, p.lat, { n: p.ref, t: p.ref + ' ' + p.name, d: lines(p.where, range(p), 'One point, not the boundary'), u: parkLink(p.ref) })) };
      }) },
    { id: 'actcover', name: 'HF coverage from the planned park', group: 'Propagation', every: 300, uses: ['band', 'mode'], credit: 'App model; KC2G/GIRO; NOAA', about: 'The chance that one home station, picked at random, copies you from the park at the hour chosen under Spots, on the selected band and mode. Broad picture only. Use the table there for nearby stations.',
      legend: [{ color: '#0e3d7e', label: '5%' }, { color: '#338ced', label: '30%' }, { color: '#cce3fd', label: '65%' }],
      make: gridLayer(async () => {
        const t = getTarget();
        if (!t) throw new Error('Choose a park under Spots first');
        const r = await api<{ grid: Grid; basisOk: boolean }>('activation/grid?lat=' + t.lat + '&lon=' + t.lon + '&band=' + getState().band + '&t=' + new Date(t.t).toISOString() + '&watts=' + t.watts + '&antenna=' + t.antenna);
        return { grid: r.grid, note: new Date(t.t).toISOString().slice(11, 16) + ' UTC' + (r.basisOk ? '' : ', a guess') };
      }, () => {
        const { mode, band } = getState();
        const mhz = HF_BANDS.find((b) => b.id === band)!.mhz;
        const color = ramp([[0.05, [14, 61, 126, 190]], [0.3, [51, 140, 237, 240]], [0.65, [204, 227, 253, 255]]]);
        return (snr) => color(reliability(snr, MODES[mode], mhz));
      }) },
  ],
};
