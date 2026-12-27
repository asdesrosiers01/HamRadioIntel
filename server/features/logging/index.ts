// Contacts from logging programs on this computer. Listen only.
import type { ServerFeature } from '../../core/feature.ts';
import type { Settings } from '../../../shared/features/logging.ts';
import { section } from '../../config.ts';
import { received } from '../../links/receive.ts';
import { n1mm } from './n1mm.ts';
import { n3fjp } from './n3fjp.ts';

export const feature: ServerFeature = {
  id: 'logging', sections: ['logging'],
  routes(r) { r.get('logging', () => ({ links: received() })); },
  start() {
    const s = section<Settings>('logging');
    const stops = [...(s.n1mmOn ? [n1mm(s.n1mmPort)] : []), ...(s.n3fjpOn ? [n3fjp(s.n3fjpHost, s.n3fjpPort)] : [])];
    return () => { for (const stop of stops) stop(); };
  },
};
