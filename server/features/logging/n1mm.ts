// Contacts that N1MM Logger+ broadcasts by UDP. Listen only: this socket never sends.
import dgram from 'node:dgram';
import { qsos, removeQso, type NewQso } from '../../adif.ts';
import { push } from '../../core/live.ts';
import { Blocked, supervise, type LinkApi } from '../../core/supervise.ts';
import { bandName, cleanCall, cleanGrid, cleanMode, receiver, tag, utc } from '../../links/receive.ts';

const NAME = 'N1MM Logger+';
const MAX_BYTES = 64 * 1024;
/** N1MM takes commands for the radio on this port. */
const COMMAND_PORT = 13064;
const QUIET_MS = 60000;
/** An edit arrives as a delete and then the new contact, so a delete waits this long. */
const HOLD_MS = 5000;

export type N1mm = { type: 'new' | 'edit' | 'delete'; id: string; call: string; stamp: string; oldCall: string; oldStamp: string; qso: NewQso | null };
const TYPES: Record<string, N1mm['type']> = { contactinfo: 'new', contactreplace: 'edit', contactdelete: 'delete' };

/** null for a message that is not about a logged contact. Throws if it is one but cannot be read. */
export function parseN1mm(b: Buffer): N1mm | null {
  if (b.length > MAX_BYTES) throw new Error('Too long');
  const xml = b.toString('utf8');
  const root = /<\s*([a-z]\w*)/i.exec(xml)?.[1].toLowerCase();
  if (!root) throw new Error('Not XML');
  // lookupinfo looks the same as a contact, but is sent while the call is only typed.
  const type = Object.hasOwn(TYPES, root) ? TYPES[root] : null;
  if (!type) return null;
  const call = cleanCall(tag(xml, 'call')) ?? '';
  const stamp = tag(xml, 'timestamp').replace(/\s+/g, ' ');
  const oldCall = tag(xml, 'oldcall').toUpperCase();
  const oldStamp = tag(xml, 'oldtimestamp').replace(/\s+/g, ' ');
  // The log keeps ids one per line, so an id is one line.
  const id = tag(xml, 'ID').replace(/\s+/g, ' ').slice(0, 100) || (call && stamp ? call + ' ' + stamp : '');
  if (type === 'delete') {
    if (!id) throw new Error('A delete that names nothing');
    return { type, id, call, stamp, oldCall, oldStamp, qso: null };
  }
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)$/.exec(stamp);
  const time = m && utc(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
  if (!call || !time) throw new Error('No call or time');
  // In units of 10 Hz. The band text is not used: it is written differently from country to country.
  const mhz = ['txfreq', 'rxfreq'].map((k) => tag(xml, k)).filter((x) => /^\d{1,9}$/.test(x)).map((x) => Number(x) / 1e5).find((x) => x > 0);
  return { type, id, call, stamp, oldCall, oldStamp, qso: { call, time, band: mhz ? bandName(mhz) : '', mode: cleanMode(tag(xml, 'mode')), ...(mhz ? { mhz } : {}), grid: cleanGrid(tag(xml, 'gridsquare')) } };
}

export function n1mm(port: number): () => void {
  let api: LinkApi | null = null;
  let heard = 0;
  const show = (state: 'listening' | 'connected' | 'quiet' = !heard ? 'listening' : Date.now() - heard < QUIET_MS ? 'connected' : 'quiet') => {
    const now = state === 'listening' ? 'Listening on UDP ' + port : state === 'quiet' ? 'Nothing heard for ' + Math.floor((Date.now() - heard) / 60000) + ' min' : '';
    api?.up([now, contacts.error()].filter(Boolean).join('. ') || undefined, state);
  };
  const contacts = receiver(NAME, 'n1mm', () => show());

  // One at a time, in the order they came.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = (job: () => Promise<unknown>) => { queue = queue.then(job).catch((e) => contacts.report('A contact was not removed: ' + (e?.message ?? e))); };
  const held = new Map<string, { m: N1mm; timer: NodeJS.Timeout }>();
  const remove = (m: N1mm) => {
    held.delete(m.id);
    inTurn(async () => { if (await removeQso('n1mm', m.id)) push('log', { added: 0, updated: 1 }); });
  };
  const take = (m: N1mm) => {
    if (m.type === 'delete') {
      if (!held.has(m.id)) held.set(m.id, { m, timer: setTimeout(() => remove(m), HOLD_MS) });
      return;
    }
    // The earlier forms of this contact, which the new one takes the place of.
    const old = new Set(m.type === 'edit' ? [m.id] : []);
    if (m.type === 'edit' && m.oldCall && m.oldStamp) old.add(m.oldCall + ' ' + m.oldStamp);
    for (const [id, h] of held) if (id === m.id || (m.type === 'edit' && m.oldCall && h.m.call === m.oldCall && h.m.stamp === m.oldStamp)) { clearTimeout(h.timer); held.delete(id); old.add(id); }
    inTurn(async () => {
      // Sent again. If the log cannot be read, saving reports it.
      if (!old.size && (await qsos().catch(() => [])).some((q) => q.sources.n1mm?.split('\n').includes(m.id))) return;
      await contacts.save(m.qso!, m.id, old.size > 0, async () => { for (const id of old) await removeQso('n1mm', id); });
    });
  };

  const stop = supervise({
    name: NAME, minMs: 5000, maxMs: 60000,
    open: (signal, link) => new Promise<void>((_, fail) => {
      if (port === COMMAND_PORT) throw new Blocked('N1MM takes radio commands on port ' + port + '. Choose another port, such as 12060');
      const s = dgram.createSocket('udp4');
      const watch = setInterval(() => { if (heard) show(); }, 5000);
      signal.addEventListener('abort', () => { clearInterval(watch); api = null; try { s.close(); } catch { /* already closed */ } }, { once: true });
      s.on('error', (e: NodeJS.ErrnoException) => fail(new Error(e.code === 'EADDRINUSE' ? 'Another program is using UDP port ' + port : 'UDP port ' + port + ': ' + e.message)));
      s.on('message', (raw) => {
        if (signal.aborted) return;
        heard = Date.now();
        show();
        try { const m = parseN1mm(raw); if (m) take(m); } catch { contacts.ignore(); }
      });
      s.bind({ port, address: '127.0.0.1', exclusive: true }, () => { if (signal.aborted) return; api = link; show(); });
    }),
  });
  return () => {
    stop();
    // A delete that still waits is done now, not forgotten.
    for (const h of [...held.values()]) { clearTimeout(h.timer); remove(h.m); }
    contacts.end();
  };
}
