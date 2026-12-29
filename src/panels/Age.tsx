import { oldText, type StaleList } from '../../shared/ages.ts';
import { useNow } from '../store.ts';

/** Shows how old something is, and nothing while it is fresh. feed: count only this source, or these. */
export function Age({ late, feed }: { late: StaleList; feed?: string | string[] }) {
  const now = useNow(30000);
  const list = late.filter(([name]) => !feed || !name || [feed].flat().includes(name));
  if (!list.length) return null;
  const names = [...new Set(list.map(([name]) => name || 'The last refresh failed'))].join(', ');
  return <small className="age" title={names}>{oldText(Math.min(...list.map(([, at]) => at)), now)}</small>;
}
