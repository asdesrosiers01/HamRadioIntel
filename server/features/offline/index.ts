import { Raw, type ServerFeature } from '../../core/feature.ts';
import { push } from '../../core/live.ts';
import { net } from '../../core/net.ts';
import type { OfflineState } from '../../../shared/features/offline.ts';
import { createPacks } from './packs.ts';

const maps = createPacks({ changed: () => push('offline', state()) });
const state = (): OfflineState => ({ net: net.state(), packs: maps.packs(), job: maps.job() });
const TILE = { 'Content-Type': 'application/vnd.mapbox-vector-tile', 'Cache-Control': 'private, max-age=3600' };

export const feature: ServerFeature = {
  id: 'offline', sections: [],
  routes(r) {
    r.get('offline', async () => { await maps.load(); return state(); });
    // Only a button of the page calls this. Nothing may start a download by itself.
    r.post('offline/packs', async (q) => { await maps.start(q.body); return state(); });
    r.post('offline/cancel', async () => { await maps.cancel(); return state(); });
    r.post('offline/packs/:id/delete', async (q) => { await maps.remove(String(q.params.id)); return state(); });
    r.get('offline/tiles/:id/:z/:x/:y', async (q) => {
      const b = await maps.tile(...(['id', 'z', 'x', 'y'].map((k) => String(q.params[k])) as [string, string, string, string]));
      return b && (b.length ? new Raw(b, { ...TILE, 'Content-Encoding': 'gzip' }) : new Raw(b, TILE, 204));
    });
  },
  start: (ctx) => net.onChange(() => ctx.push('offline', state())),
};
