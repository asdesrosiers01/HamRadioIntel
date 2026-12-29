// One line above the map when the page lost the program, or the program lost the Internet.
import { asOf } from '../../../shared/ages.ts';
import { useNow, useStore } from '../../store.ts';

/** A restart of the program or one lost request is not worth a line. */
const PATIENCE = 10000;
const layers = (n: number) => n + (n === 1 ? ' layer' : ' layers');
export function Banner() {
  const now = useNow(2000);
  const lost = useStore((s) => s.lost);
  const net = useStore((s) => s.net);
  const status = useStore((s) => s.status);
  let text = '';
  if (lost && now - lost.since >= PATIENCE) text = 'This page lost contact with the program. Last contact ' + asOf(lost.contact, now) + '. Nothing here is being updated.';
  else if (net?.state === 'offline') {
    const ages = Object.values(status).map((s) => s.age).filter((a) => !!a);
    const hidden = ages.filter((a) => a.hidden).length;
    const old = ages.length - hidden;
    text = 'Offline. ' + (net.lastOkAt ? 'Last Internet contact ' + asOf(net.lastOkAt, now) + '.' : 'Nothing has been fetched since the program started.')
      + (old ? ' ' + layers(old) + (old === 1 ? ' shows' : ' show') + ' old data.' : '') + (hidden ? ' ' + layers(hidden) + (hidden === 1 ? ' is' : ' are') + ' too old and not shown.' : '');
  }
  // The element stays, so that a screen reader announces the text when it comes.
  return <p className="offline" role="status">{text}</p>;
}
