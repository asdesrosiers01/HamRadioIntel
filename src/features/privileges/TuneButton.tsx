// Decides whether to offer tuning, for the spot list and the map popup alike. The server checks again.
import type { Settings } from '../../../shared/features/privileges.ts';
import { modeName, planTune } from '../../../shared/privileges.ts';
import { getState, tuneRig, useStore, type State } from '../../store.ts';
import './style.css';

export type Tunable = { mhz: number; mode?: string; /** Spot text, which may name a mode. */ info?: string };
/** show is false when tuning is turned off or no radio is connected. reason says why a shown button is disabled. */
export type TuneCheck = { show: boolean; ok: boolean; label: string; reason?: string };

const check = (t: Tunable, s: State): TuneCheck => {
  if (!s.station?.integrations.rigctld.allowTune || s.equipment.rig?.state !== 'connected') return { show: false, ok: false, label: 'Tune' };
  const { licence = 'none', extraMarginHz = 0 } = (s.settings.privileges ?? {}) as Partial<Settings>;
  const plan = planTune({ ...t, licence, extraMarginHz });
  if (!plan.ok) return { show: true, ok: false, label: 'Tune', reason: plan.reason };
  return { show: true, ok: true, label: plan.modeGuessed ? 'Tune (' + modeName(plan.rigMode) + ', guessed)' : 'Tune' };
};
export const tuneCheck = (t: Tunable): TuneCheck => check(t, getState());

export function TuneButton(t: Tunable) {
  // As text, because the store needs an equal value when nothing changed.
  const { show, ok, label, reason } = JSON.parse(useStore((s) => JSON.stringify(check(t, s)))) as TuneCheck;
  if (!show) return null;
  return <span className="priv-tune"><button disabled={!ok} title={reason} onClick={() => tuneRig(t.mhz, t.mode, t.info)}>{label}</button>{reason ? <small>{reason}</small> : null}</span>;
}
