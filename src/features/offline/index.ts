import type { ClientFeature } from '../types.ts';
import { OfflinePanel } from './Panel.tsx';

export const feature: ClientFeature = { id: 'offline', panels: [{ slot: 'setup', order: 40, title: 'Ready for offline', View: OfflinePanel }] };
