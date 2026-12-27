import type { ServerFeature } from '../../core/feature.ts';
import { heat } from './heat.ts';
import { lightning, rule } from './lightning.ts';
import { hms, smoke } from './smoke.ts';

export const feature: ServerFeature = {
  id: 'hazards', sections: ['hazards'], rules: [rule],
  routes(r) {
    r.get('hazards/lightning', () => lightning());
    r.get('hazards/smoke', () => smoke());
    r.get('hazards/hms', () => hms());
    r.get('hazards/heat', () => heat());
  },
};
