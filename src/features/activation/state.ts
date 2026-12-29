// The place and hour that the coverage layer is drawn for.
import { getState, setState } from '../../store.ts';

export type Target = { lat: number; lon: number; t: number; watts: number; antenna: string };
let target: Target | null = null;
export const getTarget = () => target;
/** Turning the layer off and on makes the map manager draw it anew, with the right status and no late reply over it. */
export function redraw(id: string) {
  const { layers } = getState();
  if (!layers[id]) return;
  setState({ layers: { ...layers, [id]: false } });
  setState({ layers: { ...getState().layers, [id]: true } });
}
export function setTarget(t: Target | null) {
  if (JSON.stringify(t) === JSON.stringify(target)) return;
  target = t;
  redraw('actcover');
}
