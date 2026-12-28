import type { ClientFeature } from '../types.ts';
import { Reach } from './Reach.tsx';

export const feature: ClientFeature = { id: 'reach', panels: [{ slot: 'nets', order: 50, title: 'Repeaters you can reach', View: Reach }] };
