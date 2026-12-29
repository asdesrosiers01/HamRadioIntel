import type { ClientFeature } from '../types.ts';
import { Launch } from './Launch.tsx';
import './emergency.css';

export const feature: ClientFeature = { id: 'emergency', panels: [{ slot: 'now', order: 5, title: 'Emergency', View: Launch }] };
