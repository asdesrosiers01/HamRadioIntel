// Shows the panels that features add to a tab. One that fails says so, and the rest of the page goes on.
import { Component, type ReactNode } from 'react';
import { FEATURES } from '../features/index.ts';
import type { SlotId } from '../features/types.ts';

export class Boundary extends Component<{ name: string; children: ReactNode }, { error: string }> {
  state = { error: '' };
  static getDerivedStateFromError(e: any) { return { error: e?.message || String(e) }; }
  render() {
    if (!this.state.error) return this.props.children;
    return <section><p className="err">{this.props.name} stopped working: {this.state.error}</p><button onClick={() => this.setState({ error: '' })}>Try again</button></section>;
  }
}
const PANELS = FEATURES.flatMap((f) => f.panels ?? []).sort((a, b) => a.order - b.order);
export const hasPanels = (slot: SlotId) => PANELS.some((p) => p.slot === slot);
export const Slot = ({ name }: { name: SlotId }) => <>{PANELS.filter((p) => p.slot === name).map((p) => <Boundary key={p.title} name={p.title}><p.View /></Boundary>)}</>;
