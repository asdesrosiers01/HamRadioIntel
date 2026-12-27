// Contacts from N3FJP programs over their TCP interface.
// The same connection can key the radio and change the log. So this file can send two fixed texts and nothing
// else: only dial() holds the socket, and it takes the name of a text, never a text.
import net from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import type { NewQso } from '../../adif.ts';
import { supervise, type LinkApi } from '../../core/supervise.ts';
import { bandFromText, bandName, cleanCall, cleanGrid, cleanMode, receiver, tag, utc } from '../../links/receive.ts';

const NAME = 'N3FJP';
const ASK = Object.freeze({
  program: '<CMD><PROGRAM></CMD>\r\n',
  last: '<CMD><LIST><INCLUDEALL><VALUE>1</VALUE></CMD>\r\n',
});
const MAX_CHARS = 1024 * 1024;
const FIRST_MS = 400;
const RETRY_MS = 500;
const TRIES = 3;
/** With more contacts than this waiting, they are saved without asking for their details. */
const MAX_WAITING = 20;

type Conn = { ask(which: 'program' | 'last'): void };
function dial(host: string, port: number, signal: AbortSignal, on: { open(c: Conn): void; text(s: string): void; end(e?: Error): void }) {
  const s = net.connect({ host, port });
  const utf8 = new StringDecoder('utf8');
  s.setKeepAlive(true, 30000);
  s.on('connect', () => on.open(Object.freeze({ ask: (which: 'program' | 'last') => { if (Object.hasOwn(ASK, which) && !signal.aborted && s.writable) s.write(ASK[which]); } })));
  s.on('data', (d) => on.text(utf8.write(d)));
  s.on('error', on.end);
  s.on('close', () => on.end());
  signal.addEventListener('abort', () => s.destroy(), { once: true });
}

/** Cuts a stream into the messages between <CMD> and </CMD>. overflow is called when one has no end. */
export function n3fjpMessages(message: (body: string) => void, overflow: () => void = () => {}) {
  let buf = '';
  return (chunk: string) => {
    let from = Math.max(0, buf.length - 6);
    buf += chunk;
    let done = 0;
    for (let end = buf.indexOf('</CMD>', from); end >= 0; end = buf.indexOf('</CMD>', from)) {
      // The last start before the end: an earlier one was cut short.
      // Only the part since the last message is searched, or many ends in a row would take minutes.
      const part = buf.slice(done, end);
      const start = part.lastIndexOf('<CMD>');
      if (start >= 0) message(part.slice(start + 5));
      done = from = end + 6;
    }
    buf = buf.slice(done);
    if (buf.length > MAX_CHARS) { buf = ''; overflow(); }
  };
}
const nameOf = (body: string) => /^\s*<\s*(\w+)/.exec(body)?.[1].toUpperCase() ?? '';

/** The contact in an ENTEREVENT, with an id for the log. Throws if it cannot be read. */
export function parseEntered(body: string): { id: string; qso: NewQso } {
  const call = cleanCall(tag(body, 'CALL'));
  const date = tag(body, 'QSO_DATE').replace(/\D/g, '');
  const at = tag(body, 'TIME_ON').replace(/\D/g, '');
  const d = /^(\d{4})(\d\d)(\d\d)$/.exec(date);
  const t = /^(\d\d)(\d\d)(\d\d)?$/.exec(at);
  const time = d && t && utc(+d[1], +d[2], +d[3], +t[1], +t[2], +(t[3] ?? 0));
  if (!call || !time) throw new Error('No call or time');
  const dxcc = Number(tag(body, 'DXCC'));
  return { id: call + ' ' + date + ' ' + at, qso: {
    call, time, band: bandFromText(tag(body, 'BAND')), mode: cleanMode(tag(body, 'MODE')), country: tag(body, 'COUNTRY').slice(0, 60),
    dxcc: Number.isInteger(dxcc) && dxcc > 0 && dxcc < 1000 ? dxcc : null,
  } };
}
/** What the last contact of the log adds to an entered one, or null if it is a different contact. */
export function detailsFor(q: NewQso, body: string): Partial<NewQso> | null {
  if (cleanCall(tag(body, 'CALL')) !== q.call) return null;
  const mhz = Number((tag(body, 'FREQ') || tag(body, 'FREQUENCY')).replace(',', '.'));
  const band = mhz > 0 ? bandName(mhz) : '';
  const listed = bandFromText(tag(body, 'BAND'));
  // The same station on another band is another contact.
  if (q.band && listed && listed !== q.band) return null;
  const state = tag(body, 'STATE').toUpperCase();
  const grid = cleanGrid(tag(body, 'GRIDSQUARE') || tag(body, 'GRID'));
  return { ...(grid ? { grid } : {}), ...(/^[A-Z0-9-]{1,10}$/.test(state) ? { state } : {}), ...(band && (!q.band || band === q.band) ? { mhz, band } : {}) };
}

export function n3fjp(host: string, port: number): () => void {
  let api: LinkApi | null = null;
  let program = '';
  let edited = '';
  const show = () => api?.up([program, contacts.error(), edited].filter(Boolean).join('. ') || undefined);
  const contacts = receiver(NAME, 'n3fjp', show);

  const stop = supervise({
    name: NAME, minMs: 5000, maxMs: 60000,
    open: (signal, link) => new Promise<void>((done, fail) => {
      let conn: Conn | null = null;
      let reply: ((body: string) => void) | null = null;
      let waiting = 0;
      let queue: Promise<unknown> = Promise.resolve();
      /** Ends early when the connection does, so that a contact is still saved. */
      const pause = (ms: number, early?: (end: () => void) => void) => new Promise<void>((r) => {
        if (signal.aborted) return r();
        const end = () => { clearTimeout(t); signal.removeEventListener('abort', end); r(); };
        const t = setTimeout(end, ms);
        signal.addEventListener('abort', end, { once: true });
        early?.(end);
      });
      const entered = async ({ id, qso }: { id: string; qso: NewQso }) => {
        let more = null as Partial<NewQso> | null;
        if (waiting <= MAX_WAITING) {
          // The event can come before the contact is in the log of N3FJP.
          await pause(FIRST_MS);
          for (let i = 0; i < TRIES && !more && !signal.aborted; i++) {
            await pause(RETRY_MS, (end) => {
              reply = (body) => { more = detailsFor(qso, body); if (more) end(); };
              conn?.ask('last');
            });
            reply = null;
          }
        }
        await contacts.save({ ...qso, ...more }, id);
      };
      const message = (body: string) => {
        const name = nameOf(body);
        if (name === 'PROGRAMRESPONSE') { program = [tag(body, 'PGM'), tag(body, 'VER')].join(' ').trim().slice(0, 80); show(); }
        else if (name === 'EDITDELETEEVENT') { edited = 'A contact was changed in N3FJP. Import your log again to pick up the change.'; show(); }
        else if (name === 'ENTEREVENT') {
          const q = parseEntered(body);
          waiting++;
          queue = queue.then(() => entered(q)).finally(() => { waiting--; });
        } else if (name.startsWith('LIST')) reply?.(body);
        // Anything else is not a logged contact. CALLTABEVENT is only a call that was typed.
      };
      const read = n3fjpMessages((body) => { try { message(body); } catch { contacts.ignore(); } }, () => contacts.ignore());
      dial(host, port, signal, {
        open(c) { conn = c; api = link; program = ''; show(); c.ask('program'); },
        text(s) { if (!signal.aborted) read(s); },
        end(e) {
          if (!e) return done();
          fail(new Error((e as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? 'Nothing answers at ' + host + ' port ' + port + '. Start N3FJP and turn on its TCP API' : e.message));
        },
      });
    }),
  });
  return () => { stop(); contacts.end(); };
}
