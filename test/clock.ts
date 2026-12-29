// Shifts the clock of a test server by the milliseconds in the file HRI_TEST_CLOCK, read on each call.
import { readFileSync } from 'node:fs';

const real = Date.now;
let at = 0;
let shift = 0;
Date.now = () => {
  const t = real();
  if (t - at > 5) { at = t; try { shift = Number(readFileSync(process.env.HRI_TEST_CLOCK!, 'utf8')) || 0; } catch { shift = 0; } }
  return t + shift;
};
