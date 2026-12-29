import type { ServerFeature } from '../../core/feature.ts';
import { net } from '../../core/net.ts';
import type { OfflineState } from '../../../shared/features/offline.ts';

const state = (): OfflineState => ({ net: net.state() });

export const feature: ServerFeature = {
  id: 'offline', sections: [],
  routes(r) { r.get('offline', state); },
  start: (ctx) => net.onChange(() => ctx.push('offline', state())),
};
