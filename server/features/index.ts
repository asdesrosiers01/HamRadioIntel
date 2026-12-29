// Every server feature. A feature edits its own folder, not this file.
import type { ServerFeature } from '../core/feature.ts';
import { feature as aprs } from './aprs/index.ts';
import { feature as balloons } from './balloons/index.ts';
import { feature as hazards } from './hazards/index.ts';
import { feature as nets } from './nets/index.ts';
import { feature as astro } from './astro/index.ts';
import { feature as dxneeded } from './dxneeded/index.ts';
import { feature as logging } from './logging/index.ts';
import { feature as privileges } from './privileges/index.ts';
import { feature as access } from './access/index.ts';
import { feature as planner } from './planner/index.ts';
import { feature as reach } from './reach/index.ts';
import { feature as emergency } from './emergency/index.ts';
import { feature as offline } from './offline/index.ts';
import { feature as activation } from './activation/index.ts';

export const FEATURES: readonly ServerFeature[] = [aprs, balloons, hazards, nets, astro, dxneeded, logging, privileges, access, planner, reach, emergency, offline, activation];
