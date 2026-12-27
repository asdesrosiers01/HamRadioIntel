import type { ServerFeature } from '../../core/feature.ts';
import { sessions } from './sessions.ts';

// The other routes, /api/access, /api/login and /api/logout, answer without a login, so they are in guard.ts.
export const feature: ServerFeature = {
  id: 'access', sections: ['access'],
  routes(r) { r.post('access/logout-all', () => { sessions.endAll(); }); },
};
