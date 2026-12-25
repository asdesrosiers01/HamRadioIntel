import type { ComponentType } from 'react';
import type { LayerDef } from '../map/layers.ts';

/** Tabs of the side panel. Each shows its own content first, then the feature panels by order. */
export type SlotId = 'now' | 'conditions' | 'spots' | 'sky' | 'nets' | 'radios' | 'setup';
/**
 * View draws its own <section> and heading, so it can return null when it has nothing to show.
 * title names the panel in the message shown if it fails.
 */
export type Panel = { slot: SlotId; order: number; title: string; View: ComponentType };
/** Layer ids must be unique across the whole map. */
export type ClientFeature = { id: string; layers?: LayerDef[]; panels?: Panel[] };
