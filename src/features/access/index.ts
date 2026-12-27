import type { ClientFeature } from '../types.ts';
import { AccessPanel } from './AccessPanel.tsx';

export const feature: ClientFeature = { id: 'access', panels: [{ slot: 'setup', order: 90, title: 'Access', View: AccessPanel }] };
