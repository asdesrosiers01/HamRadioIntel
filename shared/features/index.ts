// Every settings section, in the order Setup shows them. A feature edits its own file, not this one.
// A feature can have several sections, for example its connection under links and its alert under alerts.
// The first has the id of the feature; the others begin with it, such as aprs-alert.
import { BUILT_IN } from '../builtin.ts';
import type { Section } from '../sections.ts';
import { sections as aprs } from './aprs.ts';
import { sections as balloons } from './balloons.ts';
import { sections as hazards } from './hazards.ts';
import { sections as nets } from './nets.ts';
import { sections as astro } from './astro.ts';
import { sections as dxneeded } from './dxneeded.ts';
import { sections as logging } from './logging.ts';
import { sections as privileges } from './privileges.ts';
import { sections as access } from './access.ts';
import { sections as planner } from './planner.ts';
import { sections as reach } from './reach.ts';
import { sections as emergency } from './emergency.ts';
import { sections as offline } from './offline.ts';
import { sections as activation } from './activation.ts';

export const SECTIONS: readonly Section[] = [...BUILT_IN, ...aprs, ...balloons, ...hazards, ...nets, ...astro, ...dxneeded, ...logging, ...privileges, ...access, ...planner, ...reach, ...emergency, ...offline, ...activation];
