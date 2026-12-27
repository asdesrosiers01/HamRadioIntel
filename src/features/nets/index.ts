import type { ClientFeature } from '../types.ts';
import { NetEditor } from './NetEditor.tsx';
import { NetsNow, NetsPanel } from './NetsPanel.tsx';
import { SpotterPanel } from './SpotterPanel.tsx';
import './style.css';

export const feature: ClientFeature = {
  id: 'nets',
  panels: [
    { slot: 'now', order: 40, title: 'Nets', View: NetsNow },
    { slot: 'nets', order: 10, title: 'Nets by schedule', View: NetsPanel },
    { slot: 'nets', order: 20, title: 'Spotter outlook', View: SpotterPanel },
    { slot: 'nets', order: 30, title: 'My nets', View: NetEditor },
  ],
};
