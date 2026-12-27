import type { ClientFeature } from '../types.ts';
import { TuningPanel } from './TuningPanel.tsx';

export const feature: ClientFeature = { id: 'privileges', panels: [{ slot: 'setup', order: 10, title: 'Tuning', View: TuningPanel }] };
