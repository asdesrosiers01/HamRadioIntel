// Building blocks for map layers: GeoJSON, raster tiles, NASA GIBS imagery, computed grids and satellites.
import type { GeoJSONSource, ImageSource, LayerSpecification, Map as MlMap } from 'maplibre-gl';
import { circle, distanceKm, bearingDeg, type LatLon } from '../../shared/geo.ts';
import type { Grid } from '../../shared/types.ts';
import { api, getState, type LayerStatus } from '../store.ts';
import { footprintKm, locate, track, type Sat } from '../sats.ts';
import { gridImage, type RGBA } from './overlay.ts';

/** Feature properties: t = title, d = detail lines, u = link, mhz + mode + info (spot text) = tunable. */
export type F = { type: 'Feature'; geometry: any; properties: Record<string, any> };
export const pt = (lon: number, lat: number, properties: Record<string, any>): F => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties });
export const ln = (coordinates: [number, number][], properties: Record<string, any> = {}): F => ({ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties });
const fc = (features: any[]) => ({ type: 'FeatureCollection' as const, features });
export const lines = (...l: (string | null | undefined | false)[]) => l.filter(Boolean).join('\n');
export const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 90 ? m + ' min ago' : m < 2880 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago';
};
export const here = () => getState().station!;
export const range = (p: LatLon) => Math.round(distanceKm(here(), p)).toLocaleString() + ' km at ' + Math.round(bearingDeg(here(), p)) + '°';

export type Slot = 'raster' | 'fill' | 'line' | 'point';
export const SLOTS: Slot[] = ['raster', 'fill', 'line', 'point'];
/** Something is shown, but not everything could be read. */
export type Partly = { missing: string };
/** update resolves to a feature count, a short note to show beside the layer, or what is missing. */
export type Handle = { update: () => Promise<number | string | Partly | void>; tick?: (t: number) => void; remove: () => void };
export const statusOf = (r: number | string | Partly | void): LayerStatus =>
  r === 0 ? { state: 'empty' } : typeof r === 'object' ? { state: 'partial', note: r.missing } : { state: 'ok', note: typeof r === 'number' ? r.toLocaleString() : (r ?? undefined) };
/** With a source that could not be read, nothing found is an error and never "none now". */
export function counted(count: number, problem: string): number | Partly {
  if (!problem) return count;
  if (!count) throw new Error(problem);
  return { missing: problem };
}
/** Map layer ids that answer clicks. */
export const clickable = new Set<string>();

export const INK = '#efefef';
const HALO = '#0b0e12';
export const label = (field: any, size = 11, extra: any = {}) => ({ 'text-field': field, 'text-font': ['Noto Sans Regular'], 'text-size': size, ...extra });
export const halo = (color = INK) => ({ 'text-color': color, 'text-halo-color': HALO, 'text-halo-width': 1.4 });
export type Spec = { slot: Slot; type: LayerSpecification['type']; paint?: any; layout?: any; filter?: any; click?: boolean; minzoom?: number };
export const dot = (color: any, radius: any = 5, extra: any = {}): Spec => ({
  slot: 'point', type: 'circle', click: true, paint: { 'circle-radius': radius, 'circle-color': color, 'circle-stroke-color': HALO, 'circle-stroke-width': 1.5, ...extra },
});
export const tag = (field: any = ['get', 'n'], minzoom = 0): Spec => ({
  slot: 'point', type: 'symbol', minzoom, layout: label(field, 11, { 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-optional': true }), paint: halo(),
});
export const isLine = ['==', ['geometry-type'], 'LineString'];
export const isPoint = ['==', ['geometry-type'], 'Point'];
export const notPoint = ['!=', ['geometry-type'], 'Point'];
/** Clustered points with counts, then single points. */
export const clustered = (color: string, single: Spec, labelZoom: number): Spec[] => [
  { slot: 'point', type: 'circle', filter: ['has', 'point_count'], paint: { 'circle-color': color, 'circle-opacity': 0.85, 'circle-radius': ['step', ['get', 'point_count'], 9, 100, 13, 1000, 18] } },
  { slot: 'point', type: 'symbol', filter: ['has', 'point_count'], layout: label(['get', 'point_count_abbreviated']), paint: { 'text-color': '#ffffff' } },
  { ...single, filter: ['!', ['has', 'point_count']] },
  { ...tag(['get', 'n'], labelZoom), filter: ['!', ['has', 'point_count']] },
];

const setData = (map: MlMap, id: string, data: any) => (map.getSource(id) as GeoJSONSource | undefined)?.setData(data);
const drop = (map: MlMap, id: string) => { if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); };
const opacity = (id: string) => getState().opacity[id] ?? 0.7;

export function vector(specs: Spec[], load: (map: MlMap) => Promise<F[] | { features: any[]; /** Why something can be missing. */ problem?: string; /** Said instead of a count when the layer is not set up. */ off?: string }>, source: Record<string, any> = {}) {
  return (map: MlMap, id: string): Handle => {
    map.addSource(id, { type: 'geojson', data: fc([]), ...source } as any);
    const ids = specs.map((s, i) => {
      const { slot, click, ...rest } = s;
      const lid = id + '-' + i;
      map.addLayer({ ...rest, id: lid, source: id } as any, 'slot-' + slot);
      if (click) clickable.add(lid);
      return lid;
    });
    return {
      update: async () => {
        const r = await load(map);
        const features = Array.isArray(r) ? r : r.features;
        setData(map, id, fc(features));
        if (!Array.isArray(r) && r.off) return r.off;
        return counted(features.length, Array.isArray(r) ? '' : r.problem ?? '');
      },
      remove: () => {
        for (const l of ids) { clickable.delete(l); if (map.getLayer(l)) map.removeLayer(l); }
        if (map.getSource(id)) map.removeSource(id);
      },
    };
  };
}

export function raster(tiles: () => Promise<{ tiles: string[]; maxzoom: number; note?: string }>) {
  return (map: MlMap, id: string): Handle => {
    let gone = false;
    let last = '';
    let failed = false;
    // The browser loads the images itself, so only the map knows that one failed. They are asked for again at the next update.
    const onError = (e: any) => { if (e.sourceId === id) failed = true; };
    map.on('error', onError);
    return {
      update: async () => {
        const t = await tiles();
        if (gone || (t.tiles[0] === last && !failed)) return t.note;
        failed = false;
        last = t.tiles[0];
        drop(map, id);
        map.addSource(id, { type: 'raster', tiles: t.tiles, tileSize: 256, maxzoom: t.maxzoom });
        map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': opacity(id) } }, 'slot-raster');
        return t.note;
      },
      remove: () => { gone = true; map.off('error', onError); drop(map, id); },
    };
  };
}
export const IMAGE_FAILED = 'Some images could not be loaded, so an empty area does not mean that nothing is there.';

export const gibs = (layer: string, ext = 'png') => raster(async () => {
  const l = (await api<Record<string, { time: string | null; matrix: string }>>('gibs'))[layer];
  if (!l) throw new Error('NASA no longer offers this layer');
  return {
    tiles: ['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/' + layer + '/default/' + (l.time ? l.time + '/' : '') + l.matrix + '/{z}/{y}/{x}.' + ext],
    maxzoom: Number(/[0-9]+$/.exec(l.matrix)?.[0] ?? 6),
    note: l.time ? 'Image ' + l.time.slice(0, 16).replace('T', ' ') + (l.time.includes('T') ? ' UTC' : '') : undefined,
  };
});

export function gridLayer(load: (map: MlMap) => Promise<{ grid: Grid; note?: string }>, color: () => (v: number) => RGBA) {
  return (map: MlMap, id: string): Handle => {
    let gone = false;
    return {
      update: async () => {
        const r = await load(map);
        if (gone) return;
        const { url, coordinates } = gridImage(r.grid, color());
        const s = map.getSource(id) as ImageSource | undefined;
        if (s) s.updateImage({ url, coordinates });
        else {
          map.addSource(id, { type: 'image', url, coordinates });
          map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': opacity(id), 'raster-fade-duration': 0 } }, 'slot-fill');
        }
        return r.note;
      },
      remove: () => { gone = true; drop(map, id); },
    };
  };
}

export function satellites(load: () => Promise<Sat[]>, style: { color: string; radius: number; label: boolean; trails: (s: Sat) => boolean; hint: string }) {
  return (map: MlMap, id: string): Handle => {
    let sats: Sat[] = [];
    const k = (v: string) => ['==', ['get', 'k'], v];
    const trail = vector([
      { slot: 'fill', type: 'fill', paint: { 'fill-color': style.color, 'fill-opacity': 0.07 }, filter: k('foot') },
      { slot: 'line', type: 'line', paint: { 'line-color': style.color, 'line-width': 1, 'line-opacity': 0.5 }, filter: k('edge') },
      { slot: 'line', type: 'line', paint: { 'line-color': style.color, 'line-width': ['get', 'w'], 'line-opacity': ['get', 'o'] }, filter: k('past') },
      { slot: 'line', type: 'line', paint: { 'line-color': style.color, 'line-width': 1.2, 'line-opacity': 0.75, 'line-dasharray': [2, 2] }, filter: k('next') },
    ], async () => [])(map, id + '-trail');
    const dots = vector([dot(style.color, style.radius, { 'circle-stroke-width': style.radius > 2 ? 1.5 : 0 }), ...(style.label ? [tag(['get', 't'])] : [])], async () => [])(map, id);
    const draw = (t: number) => {
      const feats: F[] = [];
      for (const s of sats) {
        const p = locate(s.rec, t);
        if (p) feats.push(pt(p.lon, p.lat, { t: s.name, d: lines('Altitude ' + Math.round(p.alt).toLocaleString() + ' km', range(p) + ' along the ground', style.hint) }));
      }
      setData(map, id, fc(feats));
      return feats.length;
    };
    const drawTrails = (t: number) => {
      const feats: F[] = [];
      for (const s of sats.filter(style.trails)) {
        const p = locate(s.rec, t);
        if (!p) continue;
        const ring = circle(p, footprintKm(p.alt));
        // A footprint over a pole does not close on a flat map, so only its outline is drawn.
        if (Math.abs(ring[0][0] - ring[ring.length - 1][0]) < 180) feats.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { k: 'foot' } });
        feats.push(ln(ring, { k: 'edge' }));
        // A fading tail for where it has been, dashes for where it is going.
        for (let i = 0; i < 6; i++) feats.push(ln(track(s.rec, t, -(i + 1) * 5, -i * 5), { k: 'past', w: 3.2 - i * 0.4, o: 0.9 - i * 0.14 }));
        feats.push(ln(track(s.rec, t, 0, 95, 1.5), { k: 'next' }));
      }
      setData(map, id + '-trail', fc(feats));
    };
    let n = 0;
    return {
      update: async () => { sats = await load(); drawTrails(Date.now()); return draw(Date.now()); },
      tick: (t) => { draw(t); if (++n % 15 === 0) drawTrails(t); },
      remove: () => { dots.remove(); trail.remove(); },
    };
  };
}
