// The small part of MQTT 3.1.1 that is needed to listen. There is no way to send a PUBLISH here, on purpose.

export const MAX_MESSAGE = 1024 * 1024;
const PING_MS = 30000;
/** No byte for this long, although we ping, means the connection is dead. */
const DEAD_MS = 75000;
const ANSWER_MS = 30000;

const text = (s: string) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]); };
const word = (n: number) => Buffer.from([n >> 8, n & 255]);
function packet(first: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const size: number[] = [];
  let n = body.length;
  do { const b = n % 128; n = Math.floor(n / 128); size.push(n ? b | 128 : b); } while (n);
  return Buffer.concat([Buffer.from([first, ...size]), body]);
}
export const encode = {
  connect: (clientId: string, keepAlive = 60) => packet(0x10, text('MQTT'), Buffer.from([4, 2]), word(keepAlive), text(clientId)),
  subscribe: (id: number, topics: readonly string[]) => packet(0x82, word(id), ...topics.flatMap((t) => [text(t), Buffer.from([0])])),
  unsubscribe: (id: number, topics: readonly string[]) => packet(0xa2, word(id), ...topics.map(text)),
  puback: (id: number) => packet(0x40, word(id)),
  ping: () => packet(0xc0),
  disconnect: () => packet(0xe0),
};

export type Packet =
  | { type: 'connack'; code: number }
  | { type: 'suback'; id: number; codes: number[] }
  | { type: 'publish'; topic: string; payload: Buffer; qos: number; id: number }
  | { type: 'other' };

/** Turns chunks of any size into packets. Throws on anything malformed or too big; the connection must then end. */
export function decoder(max = MAX_MESSAGE) {
  let held: Buffer = Buffer.alloc(0);
  return (chunk: Uint8Array): Packet[] => {
    held = Buffer.concat([held, chunk]);
    const out: Packet[] = [];
    for (;;) {
      let size = 0;
      let at = 1;
      for (let scale = 1; ; scale *= 128, at++) {
        if (at > 4) throw new Error('Malformed data');
        if (at >= held.length) return out;
        size += (held[at] & 127) * scale;
        if (held[at] < 128) break;
      }
      if (size > max) throw new Error('A message was too big');
      const start = at + 1;
      if (held.length < start + size) return out;
      out.push(read(held[0], held.subarray(start, start + size)));
      held = held.subarray(start + size);
    }
  };
}
function read(first: number, b: Buffer): Packet {
  const need = (n: number) => { if (b.length < n) throw new Error('Malformed data'); };
  switch (first >> 4) {
    case 2: need(2); return { type: 'connack', code: b[1] };
    case 9: need(3); return { type: 'suback', id: b.readUInt16BE(0), codes: [...b.subarray(2)] };
    case 3: {
      const qos = (first >> 1) & 3;
      if (qos > 1) throw new Error('Unexpected delivery level');
      need(2);
      let at = 2 + b.readUInt16BE(0);
      need(at + (qos ? 2 : 0));
      const topic = b.toString('utf8', 2, at);
      const id = qos ? b.readUInt16BE(at) : 0;
      if (qos) at += 2;
      return { type: 'publish', topic, payload: Buffer.from(b.subarray(at)), qos, id };
    }
    default: return { type: 'other' };
  }
}

export type Events = { open(): void; data(b: Uint8Array): void; close(): void };
/** Opens a connection. Tests give their own. */
export type Transport = (url: string, on: Events) => { send(b: Uint8Array): void; close(): void };
export const webSocket: Transport = (url, on) => {
  let ws: WebSocket;
  // The address holds a temporary key, and some errors quote it.
  try { ws = new WebSocket(url, 'mqtt'); } catch { throw new Error('The address could not be used'); }
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => on.open();
  ws.onmessage = (e) => on.data(typeof e.data === 'string' ? Buffer.from(e.data) : new Uint8Array(e.data));
  ws.onerror = () => on.close();
  ws.onclose = () => on.close();
  return { send: (b) => { if (ws.readyState === 1) ws.send(new Uint8Array(b)); }, close: () => ws.close() };
};

/** The connection ended before the server accepted it. */
export class Refused extends Error {}
export type Client = { subscribe(topics: readonly string[]): void; unsubscribe(topics: readonly string[]): void; end(e: Error): void };
export type MqttOptions = {
  url: string; transport: Transport; clientId: string; signal: AbortSignal;
  /** Subscribed before up() is called. */
  topics: readonly string[];
  up(c: Client): void;
  message(topic: string, payload: Buffer): void;
};

/** Runs one connection. Rejects when it ends, whatever the reason. */
export function runMqtt(o: MqttOptions): Promise<never> {
  return new Promise((_, fail) => {
    let over = false;
    let accepted = false;
    let ready = false;
    let heard = Date.now();
    let next = 1;
    let link: ReturnType<Transport> | null = null;
    const timers: NodeJS.Timeout[] = [];
    const end = (e: Error) => {
      if (over) return;
      over = true;
      timers.forEach(clearTimeout);
      o.signal.removeEventListener('abort', aborted);
      try { if (accepted) link?.send(encode.disconnect()); link?.close(); } catch { /* already closed */ }
      fail(e);
    };
    const aborted = () => end(o.signal.reason instanceof Error ? o.signal.reason : new Error('Stopped'));
    if (o.signal.aborted) return aborted();
    o.signal.addEventListener('abort', aborted, { once: true });
    const send = (b: Uint8Array) => { if (!over) try { link?.send(b); } catch { end(new Error('The connection broke')); } };
    const id = () => { const n = next; next = (next % 65535) + 1; return n; };
    const client: Client = {
      subscribe: (t) => send(encode.subscribe(id(), t)),
      unsubscribe: (t) => send(encode.unsubscribe(id(), t)),
      end,
    };
    timers.push(setTimeout(() => { if (!ready) end(accepted ? new Error('No answer to the subscription') : new Refused('No answer')); }, ANSWER_MS));
    timers.push(setInterval(() => {
      if (!accepted) return;
      if (Date.now() - heard > DEAD_MS) return end(new Error('The connection went silent'));
      send(encode.ping());
    }, PING_MS));
    const parse = decoder();
    let first = 0;
    const take = (p: Packet) => {
      if (p.type === 'connack') {
        if (accepted) return end(new Error('Malformed data'));
        if (p.code) return end(new Refused('The connection was refused (code ' + p.code + ')'));
        accepted = true;
        first = next;
        client.subscribe(o.topics);
      } else if (!accepted) end(new Refused('Unexpected data'));
      else if (p.type === 'suback' && p.id === first && !ready) {
        if (p.codes.some((c) => c > 2)) return end(new Error('The subscription was refused'));
        ready = true;
        o.up(client);
      } else if (p.type === 'publish') {
        if (p.qos === 1) send(encode.puback(p.id));
        o.message(p.topic, p.payload);
      }
    };
    try {
      link = o.transport(o.url, {
        open: () => send(encode.connect(o.clientId)),
        data: (b) => { if (over) return; heard = Date.now(); try { for (const p of parse(b)) { if (over) return; take(p); } } catch (e: any) { end(e); } },
        close: () => end(accepted ? new Error('The connection was closed') : new Refused('Could not connect')),
      });
      // It ended while it was being opened.
      if (over) link.close();
    } catch (e: any) { end(e); }
  });
}
