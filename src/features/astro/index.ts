import type { ClientFeature } from '../types.ts';
import { MeteorPanel } from './MeteorPanel.tsx';
import { MoonPanel, SkyToday } from './MoonPanel.tsx';
import './style.css';

export const feature: ClientFeature = {
  id: 'astro',
  panels: [
    { slot: 'sky', order: 50, title: 'Moonbounce', View: MoonPanel },
    { slot: 'sky', order: 51, title: 'Meteor showers', View: MeteorPanel },
    { slot: 'now', order: 50, title: 'Sky today', View: SkyToday },
  ],
};
