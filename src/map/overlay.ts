// Turns lat/lon grids and the night side into Web Mercator images.
import type { Grid } from '../../shared/types.ts';
import { D, clamp } from '../../shared/geo.ts';

export type RGBA = [number, number, number, number];
export type Corners = [[number, number], [number, number], [number, number], [number, number]];
const MAX = 85.0511;
const toY = (lat: number) => Math.asinh(Math.tan(clamp(lat, -MAX, MAX) * D));
const toLat = (y: number) => Math.atan(Math.sinh(y)) / D;

/** Smooth ramp through colour stops, clear below the first. */
export function ramp(stops: [number, RGBA][], clearBelow = true) {
  return (v: number): RGBA => {
    if (v <= stops[0][0]) return clearBelow ? [0, 0, 0, 0] : stops[0][1];
    for (let i = 1; i < stops.length; i++) {
      if (v <= stops[i][0]) {
        const f = (v - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]);
        return stops[i][1].map((c, k) => stops[i - 1][1][k] + f * (c - stops[i - 1][1][k])) as RGBA;
      }
    }
    return stops[stops.length - 1][1];
  };
}
export function gridImage(g: Grid, color: (v: number) => RGBA): { url: string; coordinates: Corners } {
  const world = g.cols * g.dLon >= 359;
  const west = world ? -180 : g.lon0;
  const east = world ? 180 : g.lon0 + (g.cols - 1) * g.dLon;
  const south = Math.max(-MAX, g.lat0);
  const north = Math.min(MAX, g.lat0 + (g.rows - 1) * g.dLat);
  const W = world ? 720 : 480;
  const H = world ? 720 : 480;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const cx = cv.getContext('2d')!;
  const img = cx.createImageData(W, H);
  const yn = toY(north);
  const ys = toY(south);
  const at = (r: number, c: number) => {
    if (world) c = ((c % g.cols) + g.cols) % g.cols;
    return r < 0 || r >= g.rows || c < 0 || c >= g.cols ? null : g.values[r * g.cols + c];
  };
  for (let py = 0; py < H; py++) {
    const fr = (toLat(yn + ((ys - yn) * (py + 0.5)) / H) - g.lat0) / g.dLat;
    const r0 = Math.floor(fr);
    for (let px = 0; px < W; px++) {
      const fc = (west + ((east - west) * (px + 0.5)) / W - g.lon0) / g.dLon;
      const c0 = Math.floor(fc);
      // Bilinear over whichever corners have data.
      let sum = 0;
      let w = 0;
      for (const [r, c] of [[r0, c0], [r0, c0 + 1], [r0 + 1, c0], [r0 + 1, c0 + 1]]) {
        const v = at(r, c);
        if (v === null) continue;
        const k = (1 - Math.abs(fr - r)) * (1 - Math.abs(fc - c));
        sum += k * v;
        w += k;
      }
      if (w < 0.25) continue;
      img.data.set(color(sum / w), (py * W + px) * 4);
    }
  }
  cx.putImageData(img, 0, 0);
  return { url: cv.toDataURL(), coordinates: [[west, north], [east, north], [east, south], [west, south]] };
}

let lights: Promise<ImageData | null> | null = null;
const N = 1024;
function cityLights(): Promise<ImageData | null> {
  return (lights ??= new Promise((done) => {
    const im = new Image();
    im.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = N;
      const x = c.getContext('2d')!;
      x.drawImage(im, 0, 0, N, N);
      done(x.getImageData(0, 0, N, N));
    };
    im.onerror = () => { lights = null; done(null); };
    im.src = '/api/night.jpg';
  }));
}
/** Night side: twilight fades through 18 degrees, with NASA city lights if wanted. */
export async function nightImage(sun: { lat: number; lon: number }, withLights: boolean): Promise<string> {
  const tex = withLights ? await cityLights() : null;
  const cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const cx = cv.getContext('2d')!;
  const img = cx.createImageData(N, N);
  const cos = Float32Array.from({ length: N }, (_, x) => Math.cos((-180 + ((x + 0.5) * 360) / N - sun.lon) * D));
  const s1 = Math.sin(sun.lat * D);
  const c1 = Math.cos(sun.lat * D);
  for (let y = 0; y < N; y++) {
    const lat = toLat(Math.PI * (1 - (2 * (y + 0.5)) / N)) * D;
    const a = Math.sin(lat) * s1;
    const b = Math.cos(lat) * c1;
    for (let x = 0; x < N; x++) {
      const s = a + b * cos[x];
      if (s > 0) continue;
      const dark = Math.min(1, 0.08 + (-s / 0.309) * 0.92);
      const i = (y * N + x) * 4;
      if (tex) { img.data[i] = tex.data[i]; img.data[i + 1] = tex.data[i + 1]; img.data[i + 2] = tex.data[i + 2]; img.data[i + 3] = 235 * dark; } else { img.data[i] = 2; img.data[i + 1] = 5; img.data[i + 2] = 12; img.data[i + 3] = 200 * dark; }
    }
  }
  cx.putImageData(img, 0, 0);
  return cv.toDataURL();
}
export const WORLD: Corners = [[-180, MAX], [180, MAX], [180, -MAX], [-180, -MAX]];
