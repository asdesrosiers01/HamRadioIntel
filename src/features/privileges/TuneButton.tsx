// Decides whether to offer tuning, for the spot list and the map popup alike. Stub: the licence limits
// come with the privileges feature.
import { getState, tuneRig, useStore, type State } from '../../store.ts';

export type Tunable = { mhz: number; mode?: string; /** Spot text, which may name a mode. */ info?: string };
/** show is false when tuning is turned off or no radio is connected. reason says why a shown button is disabled. */
export type TuneCheck = { show: boolean; ok: boolean; label: string; reason?: string };

const check = (_t: Tunable, s: State): TuneCheck => ({ show: !!s.station?.integrations.rigctld.allowTune && s.equipment.rig?.state === 'connected', ok: true, label: 'Tune' });
export const tuneCheck = (t: Tunable): TuneCheck => check(t, getState());

export function TuneButton(t: Tunable) {
  const canTune = useStore((s) => check(t, s).show);
  if (!canTune) return null;
  const { ok, label, reason } = tuneCheck(t);
  return <button disabled={!ok} title={reason} onClick={() => tuneRig(t.mhz, t.mode, t.info)}>{label}</button>;
}
