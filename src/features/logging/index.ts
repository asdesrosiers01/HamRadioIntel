import type { ClientFeature } from '../types.ts';
import { LoggingPanel } from './LoggingPanel.tsx';

export const feature: ClientFeature = { id: 'logging', panels: [{ slot: 'radios', order: 10, title: 'Logging', View: LoggingPanel }] };
