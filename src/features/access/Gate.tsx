// Wraps the whole page. Stub: the optional password login comes with the access feature.
// store.ts raises the window event 'hri-login' when the server answers 401.
import type { ReactNode } from 'react';

export function Gate({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
