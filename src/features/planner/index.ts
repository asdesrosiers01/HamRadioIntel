import type { ClientFeature } from '../types.ts';
import { Planner } from './Planner.tsx';

export const feature: ClientFeature = { id: 'planner', panels: [{ slot: 'conditions', order: 10, title: 'Path planner', View: Planner }] };
