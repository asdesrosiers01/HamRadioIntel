// Opens the emergency view for the address #emergency, so that it also works from a bookmark and before Setup.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { HASH } from './Launch.tsx';
import { View } from './View.tsx';

const isOpen = () => location.hash === HASH;
export function EmergencyHost() {
  const [open, setOpen] = useState(isOpen);
  useEffect(() => { const f = () => setOpen(isOpen()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  useEffect(() => {
    if (!open) return;
    const root = document.getElementById('root');
    // Paper size belongs to this view only. In a style sheet it would change every print of the page.
    const paper = document.createElement('style');
    paper.textContent = '@page { size: letter landscape; margin: 10mm }';
    document.head.append(paper);
    document.body.classList.add('em-open');
    root?.setAttribute('inert', '');
    return () => { paper.remove(); document.body.classList.remove('em-open'); root?.removeAttribute('inert'); document.getElementById('em-launch')?.focus(); };
  }, [open]);
  const close = () => { history.replaceState(null, '', location.pathname + location.search); setOpen(false); };
  return open ? createPortal(<View close={close} />, document.body) : null;
}
