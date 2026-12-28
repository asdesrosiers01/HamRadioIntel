import type { ClientFeature } from '../types.ts';
import type { NeededReply } from '../../../shared/needed.ts';
import { NO_LOG, isOpen, needTitle, unread } from '../../../shared/needed.ts';
import { api } from '../../store.ts';
import { ago, dot, lines, pt, tag, vector } from '../../map/kit.ts';
import { NeededPanel, WorthWorking } from './NeededPanel.tsx';

export const feature: ClientFeature = {
  id: 'dxneeded',
  layers: [{
    id: 'needed', name: 'Needed stations', group: 'On the air', every: 60, sections: ['dxneeded', 'privileges'], events: ['log'], credit: 'Countries: cty.dat by Jim Reisert AD1C',
    about: 'Stations on the air that would give you a new country, US state or grid. Many are placed at the middle of their country.',
    legend: [{ color: '#f2b84b', label: 'Open for you' }, { color: '#8a94a0', label: 'Not open, or not known' }],
    make: vector([dot(['match', ['get', 'o'], 1, '#f2b84b', '#8a94a0'], 6), tag()], async () => {
      const r = await api<NeededReply>('needed');
      if (r.reason === NO_LOG) return { features: [], off: r.reason };
      if (r.reason) throw new Error(r.reason);
      const features = r.items.filter((i) => i.lat !== null && i.lon !== null).map((i) => pt(i.lon!, i.lat!, {
        o: isOpen(i.open) ? 1 : 0, n: i.call, t: i.call, d: lines(...i.needs.map(needTitle), i.mhz.toFixed(4) + ' MHz ' + i.mode, i.open.text, i.licence, i.source + ', ' + ago(i.time)), mhz: i.mhz, mode: i.mode, info: i.info,
      }));
      return { features, problem: unread(r.sources) };
    }),
  }],
  panels: [
    { slot: 'spots', order: 10, title: 'Needed', View: NeededPanel },
    { slot: 'now', order: 50, title: 'Worth working now', View: WorthWorking },
  ],
};
