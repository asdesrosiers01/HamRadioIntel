// Splits a KISS byte stream into frames, and reads the AX.25 frames that carry APRS. Bytes in, never out.
import type { Hop, Packet } from './parse.ts';

const FEND = 0xc0;
const FESC = 0xdb;
const MAX_FRAME = 2048;

export class KissFrames {
  private buf = Buffer.alloc(MAX_FRAME);
  private n = 0;
  private escaped = false;
  /** Skip to the next FEND: nothing seen yet, or the frame is too long. */
  private skip = true;
  /** Complete frames, with the KISS type byte first. */
  add(d: Uint8Array): Buffer[] {
    const out: Buffer[] = [];
    for (let b of d) {
      if (b === FEND) {
        // FEND always ends a frame, also after a stray escape, so one bad frame cannot spoil the next.
        if (!this.skip && this.n) out.push(Buffer.from(this.buf.subarray(0, this.n)));
        this.n = 0;
        this.skip = this.escaped = false;
        continue;
      }
      if (this.skip) continue;
      if (this.escaped) {
        this.escaped = false;
        if (b === 0xdc) b = FEND; else if (b === 0xdd) b = FESC; else continue;
      } else if (b === FESC) { this.escaped = true; continue; }
      if (this.n === MAX_FRAME) { this.skip = true; this.n = 0; } else this.buf[this.n++] = b;
    }
    return out;
  }
}

function address(b: Uint8Array): Hop | null {
  let call = '';
  for (let i = 0; i < 6; i++) { if (b[i] & 1) return null; call += String.fromCharCode(b[i] >> 1); }
  call = call.trimEnd();
  if (!/^[A-Z0-9]+$/.test(call)) return null;
  const ssid = (b[6] >> 1) & 15;
  return { call: ssid ? call + '-' + ssid : call, used: !!(b[6] & 0x80) };
}

/** An APRS packet from a KISS frame, or null when it is anything else. */
export function parseAx25(frame: Uint8Array): Packet | null {
  // Low nibble: 0 is data. The high nibble is the radio channel, which does not matter here.
  if (!frame.length || frame[0] & 15) return null;
  const f = frame.subarray(1);
  const all: Hop[] = [];
  let at = 0;
  for (let last = false; !last; at += 7) {
    // Destination, source and up to 8 digipeaters.
    if (all.length === 10 || f.length < at + 7) return null;
    const a = address(f.subarray(at, at + 7));
    if (!a) return null;
    all.push(a);
    last = !!(f[at + 6] & 1);
  }
  if (all.length < 2 || f[at] !== 0x03 || f[at + 1] !== 0xf0 || f.length === at + 2) return null;
  return { source: all[1].call, dest: all[0].call, path: all.slice(2), payload: Buffer.from(f.subarray(at + 2)) };
}
