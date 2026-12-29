import { useState } from 'react';
import { OUTCOME_WORDS, WORDS, bandOfReach, inTen, type Outcome, type ReachDetail, type ReachItem, type ReachReply, type Word } from '../../../shared/reach.ts';
import { Seg } from '../../panels/Conditions.tsx';
import { send, toast, useApi } from '../../store.ts';

const KEY = 'hri-reach';
const COLOR: Record<Word, string> = { should: '#4fd66b', may: '#f2b84b', unlikely: '#9aa4ae', none: '#6b7580' };
const wind = (deg: number) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
const some = (n: number, one: string, more: string) => (n ? [n + ' ' + (n === 1 ? one : more)] : []);

export function Reach() {
  const [on, setOn] = useState(() => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } });
  const [band, setBand] = useState('All');
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const r = useApi<ReachReply>(on ? 'reach' : null);
  const d = r.data;
  const mark = (id: string, outcome: Outcome | null) => send('reach/' + encodeURIComponent(id) + '/mark', 'POST', { outcome }).then(r.reload, (e) => toast(e.message));
  const items = d?.items.filter((x) => band === 'All' || bandOfReach(x.outMhz) === (band === '2 m' ? '2m' : '70cm')) ?? [];
  const shown = all ? items : items.slice(0, 25);
  const s = d?.skipped;
  const left = s ? [...some(s.noOffset, 'has no usable offset', 'have no usable offset'), ...some(s.offAir, 'is listed as off the air', 'are listed as off the air'), ...some(s.duplicate, 'is a duplicate', 'are duplicates'), ...some(s.otherMode, 'is not a voice repeater', 'are not voice repeaters')] : [];
  return <section>
    <div className="row"><h2>Repeaters you can reach</h2>{d ? <Seg value={band} options={['All', '2 m', '70 cm']} onChange={(v) => { setBand(v); setAll(false); }} label="Band" /> : null}</div>
    {!on ? <>
      <p>An estimate for each 2 m and 70 cm repeater near you, from the hills in between and your own antenna and radio.</p>
      <p className="dim">The first time this downloads about 20 MB of terrain. The terrain server (AWS) sees which area of about 15 km you are in.</p>
      <button type="button" onClick={() => { try { localStorage.setItem(KEY, '1'); } catch { /* private window */ } setOn(true); }}>Work it out</button>
    </> : r.error && !d ? <><p className="err">{r.error}</p><button type="button" onClick={r.reload}>Try again</button></>
      : !d ? <p className="dim" role="status">Reading terrain. The first time can take a minute or more.</p> : <>
      {d.stale ? <p className="note">The repeater list could not be refreshed. It is from {new Date(d.listAt).toLocaleDateString()}.</p> : null}
      {d.missingTerrain ? <p className="note">Some terrain could not be downloaded, so some repeaters are not calculated. It is tried again in 10 minutes.</p> : null}
      {items.length ? <ul className="passes">{shown.map((x) => <Row key={x.id} x={x} open={open === x.id} toggle={() => setOpen(open === x.id ? null : x.id)} mark={(o) => mark(x.id, o)} />)}</ul> : <p className="dim">No repeaters listed within {d.radiusKm} km. You can change the distance under Setup, Repeater reach.</p>}
      {items.length > shown.length ? <button type="button" onClick={() => setAll(true)}>Show all {items.length}</button> : null}
      {d.total > d.items.length ? <p className="dim">Only the nearest {d.items.length} of {d.total} are worked out.</p> : null}
      {d.score ? <p>{d.score.marked < 10 ? d.score.marked + ' marked. After 10 you will see here how well the estimates did.' : [d.score.shouldTotal ? 'Of ' + d.score.shouldTotal + ' you marked that were rated Should reach, you worked ' + d.score.shouldWorked + '.' : '', d.score.unlikelyTotal ? 'Of ' + d.score.unlikelyTotal + ' rated Unlikely, you worked ' + d.score.unlikelyWorked + '.' : ''].join(' ')}</p> : null}
      <p className="dim">{d.assumed.join(' ')}</p>
      {left.length ? <p className="dim">Left out: {left.join(', ')}.</p> : null}
      <p className="dim">Estimates from terrain and typical repeater equipment, not compared with contacts on the air. Trees, buildings and wrong listings can change the result. Listen before you rely on one. List: hearham.com. Terrain: Mapzen/Tilezen, USGS and others.</p>
    </>}
  </section>;
}

function Row({ x, open, toggle, mark }: { x: ReachItem; open: boolean; toggle: () => void; mark: (o: Outcome | null) => void }) {
  const split = x.inMhz > x.outMhz ? '+' : '-';
  return <li>
    <div><span><b>{x.call}</b> <span className="num">{x.outMhz.toFixed(4).replace(/0$/, '')} {split}</span>{x.tone ? (/^\d/.test(x.tone) ? ' tone ' : ' ') + x.tone : ''}</span><b style={{ color: x.mark ? 'var(--ink)' : COLOR[x.listedUp ? x.result : 'none'] }}>{x.mark ? OUTCOME_WORDS[x.mark.outcome] : x.listedUp ? WORDS[x.result] : 'Listed as off the air'}</b></div>
    <div className="dim">{[x.mode, x.city, Math.round(x.km) + ' km ' + wind(x.bearing)].filter(Boolean).join(', ')}</div>
    <div className="dim">{[x.mark && x.listedUp ? 'Estimate: ' + WORDS[x.result].toLowerCase() + '.' : '', x.listedUp ? '' : 'If it is on: ' + WORDS[x.result].toLowerCase() + '.', x.reason, ...x.notes.filter((n) => n !== x.reason)].filter(Boolean).join(' ')}</div>
    <div className="buttons">
      {x.two === null ? null : <button type="button" aria-expanded={open} aria-label={(open ? 'Hide the path' : 'Show the path') + ' to ' + x.call + ' ' + x.outMhz.toFixed(3)} onClick={toggle}>{open ? 'Hide the path' : 'Show the path'}</button>}
      <select aria-label={'What you found with ' + x.call + ' ' + x.outMhz.toFixed(3)} value={x.mark?.outcome ?? ''} onChange={(e) => mark((e.target.value || null) as Outcome | null)}><option value="">Not tried</option><option value="worked">I worked it</option><option value="heard">I only heard it</option><option value="no">I could not reach it</option></select>
    </div>
    {open ? <Path id={x.id} /> : null}
  </li>;
}

function Path({ id }: { id: string }) {
  const r = useApi<ReachDetail>('reach/' + encodeURIComponent(id));
  if (r.error) return <p className="err">{r.error}</p>;
  if (!r.data) return <p className="dim">Drawing the path…</p>;
  const { item: x, profile: p } = r.data;
  const near = (n: number) => 'about ' + n + ' dB, probably between ' + (n - 17) + ' and ' + (n + 17);
  const what = p ? (p.obstacle ? (p.obstacle.aboveM > 0 ? 'Ground at ' + p.obstacle.km + ' km stands ' + p.obstacle.aboveM + ' m above the straight line.' : 'Ground at ' + p.obstacle.km + ' km comes close to the straight line.') : 'The path is clear of the ground.') : '';
  return <div>
    {p ? <Drawing p={p} what={what} /> : null}
    <p>{what}</p>
    <dl><dt>To spare when you listen</dt><dd>{near(x.hearDb!)}</dd><dt>To spare when you transmit</dt><dd>{near(x.workDb!)}</dd></dl>
    <p className="dim">By this estimate both directions work in {inTen(x.two!)} such cases. It is not a measured success rate. The drawing uses the highest ground near the listed point and a repeater antenna 20 m up.</p>
  </div>;
}
function Drawing({ p, what }: { p: NonNullable<ReachDetail['profile']>; what: string }) {
  const [w, h] = [340, 120];
  const far = p.km[p.km.length - 1];
  const low = Math.min(...p.groundM, ...p.clearM);
  const high = Math.max(...p.groundM, ...p.lineM);
  const X = (km: number) => (km / far) * w;
  const Y = (m: number) => 6 + (1 - (m - low) / Math.max(1, high - low)) * (h - 12);
  const pts = (v: number[]) => v.map((m, i) => X(p.km[i]).toFixed(1) + ',' + Y(m).toFixed(1)).join(' ');
  return <svg viewBox={'0 0 ' + w + ' ' + (h + 14)} role="img" aria-label={'Ground between you and the repeater, ' + Math.round(far) + ' km. ' + what} style={{ width: '100%' }}>
    <polygon points={'0,' + h + ' ' + pts(p.groundM) + ' ' + w + ',' + h} fill="#5b4a34" />
    <polyline points={pts(p.clearM)} fill="none" stroke="#9aa4ae" strokeDasharray="3 3" />
    <polyline points={pts(p.lineM)} fill="none" stroke="#f2b84b" strokeWidth="1.5" />
    {p.obstacle ? <circle cx={X(p.obstacle.km)} cy={Y(p.groundM[p.km.reduce((b, k, i) => (Math.abs(k - p.obstacle!.km) < Math.abs(p.km[b] - p.obstacle!.km) ? i : b), 0)])} r="4" fill="#ea5a5a" /> : null}
    <text x="0" y={h + 12} fontSize="10" fill="#9aa4ae">You</text><text x={w} y={h + 12} fontSize="10" fill="#9aa4ae" textAnchor="end">Repeater, {Math.round(far)} km</text>
  </svg>;
}
