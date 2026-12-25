// Every settings section, in the order Setup shows them. A feature edits its own file, not this one.
import { BUILT_IN } from '../builtin.ts';
import type { Section } from '../sections.ts';
import { section as aprs } from './aprs.ts';
import { section as balloons } from './balloons.ts';
import { section as hazards } from './hazards.ts';
import { section as nets } from './nets.ts';
import { section as astro } from './astro.ts';
import { section as dxneeded } from './dxneeded.ts';
import { section as logging } from './logging.ts';
import { section as privileges } from './privileges.ts';
import { section as access } from './access.ts';

export const SECTIONS: readonly Section[] = [...BUILT_IN, aprs, balloons, hazards, nets, astro, dxneeded, logging, privileges, access];
