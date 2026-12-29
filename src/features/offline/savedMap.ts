// The base map drawn from saved areas, over the built-in world map. The style is our own; the tiles follow the
// OpenMapTiles schema (https://openmaptiles.org/schema/).
import type { LayerSpecification, Map as MlMap } from 'maplibre-gl';
import type { Pack } from '../../../shared/features/offline.ts';
import { MIN_ZOOM, boundsOf } from '../../../shared/tiles.ts';
import type { State } from '../../store.ts';

const LAND = '#35414d';
const WATER = '#17212b';
const INK = '#efefef';
const HALO = '#0b0e12';
/** Required by the licences of the map. Written here, so that no HTML from another server is used. */
const CREDIT = '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

export type Base = State['base'];
/** The base map to draw. Without the Internet a picture map gives way to what is stored here. The choice itself stays. */
export function effectiveBase({ base, wall, net, packs }: Pick<State, 'base' | 'wall' | 'net' | 'packs'>): Base {
  const offline = net?.state === 'offline';
  // Saved areas start at zoom 6, and the wall map shows the whole world.
  if (wall) return offline ? 'dark' : 'earth';
  return offline && (base === 'earth' || base === 'streets') ? (packs.length ? 'saved' : 'dark') : base;
}

const name = ['coalesce', ['get', 'name:latin'], ['get', 'name']];
const text = (field: unknown, size: unknown, more: object = {}) => ({ 'text-field': field, 'text-font': ['Noto Sans Regular'], 'text-size': size, ...more });
const halo = (color = INK) => ({ 'text-color': color, 'text-halo-color': HALO, 'text-halo-width': 1.3 });
const wide = (...stops: number[]) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops];
const kind = (...c: string[]) => ['in', ['get', 'class'], ['literal', c]];
type Part = { type: LayerSpecification['type']; from: string; minzoom?: number; filter?: unknown; layout?: object; paint: object };
const GROUND: Part[] = [
  { type: 'fill', from: 'landcover', filter: kind('wood', 'forest'), paint: { 'fill-color': '#34493f', 'fill-opacity': 0.6 } },
  { type: 'fill', from: 'park', paint: { 'fill-color': '#34493f', 'fill-opacity': 0.4 } },
  { type: 'fill', from: 'water', paint: { 'fill-color': WATER } },
  { type: 'line', from: 'waterway', paint: { 'line-color': WATER, 'line-width': wide(8, 0.6, 14, 2.5) } },
  { type: 'line', from: 'aeroway', minzoom: 11, paint: { 'line-color': '#7a8794', 'line-width': wide(11, 0.6, 14, 4) } },
  { type: 'line', from: 'transportation', minzoom: 12, filter: kind('minor', 'service'), paint: { 'line-color': '#566371', 'line-width': wide(12, 0.4, 16, 5) } },
  { type: 'line', from: 'transportation', minzoom: 9, filter: kind('secondary', 'tertiary'), paint: { 'line-color': '#6b7886', 'line-width': wide(9, 0.5, 16, 8) } },
  { type: 'line', from: 'transportation', filter: kind('trunk', 'primary'), paint: { 'line-color': '#8f8468', 'line-width': wide(6, 0.5, 16, 10) } },
  { type: 'line', from: 'transportation', filter: kind('motorway'), paint: { 'line-color': '#b8995a', 'line-width': wide(6, 0.9, 16, 13) } },
  { type: 'line', from: 'boundary', filter: ['all', ['in', ['get', 'admin_level'], ['literal', [2, 4]]], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': '#8a94a0', 'line-width': 1, 'line-dasharray': [3, 2] } },
];
const LABELS: Part[] = [
  { type: 'symbol', from: 'transportation_name', minzoom: 10, filter: ['has', 'ref'], layout: text(['get', 'ref'], 10, { 'symbol-placement': 'line', 'symbol-spacing': 350 }), paint: halo('#e0c58a') },
  { type: 'symbol', from: 'mountain_peak', minzoom: 11, layout: text(['concat', '▲ ', name, ['case', ['has', 'ele'], ['concat', ' ', ['to-string', ['get', 'ele']], ' m'], '']], 10.5), paint: halo('#c8d6c2') },
  { type: 'symbol', from: 'place', minzoom: 10, filter: kind('village'), layout: text(name, 11), paint: halo('#cfd5db') },
  { type: 'symbol', from: 'place', minzoom: 8, filter: kind('town'), layout: text(name, 12), paint: halo() },
  { type: 'symbol', from: 'place', filter: kind('city'), layout: text(name, ['interpolate', ['linear'], ['zoom'], 6, 12, 12, 17]), paint: halo() },
];

const PREFIX = 'saved-';
let drawn = '';
/** Draws these areas, or none. Does nothing when they are already drawn. */
export function drawSaved(map: MlMap, packs: readonly Pack[]) {
  const key = packs.map((p) => p.id).join();
  if (key === drawn && (!key || map.getSource(PREFIX + 'land'))) return;
  drawn = key;
  for (const l of map.getLayersOrder()) if (l.startsWith(PREFIX)) map.removeLayer(l);
  for (const s of Object.keys(map.getStyle().sources)) if (s.startsWith(PREFIX)) map.removeSource(s);
  if (!packs.length) return;
  const add = (l: object) => map.addLayer({ minzoom: MIN_ZOOM, ...l } as LayerSpecification, 'slot-raster');
  // The tiles hold water but no land, and the coarse coast of the world map would show wrongly beneath them.
  map.addSource(PREFIX + 'land', { type: 'geojson', data: { type: 'FeatureCollection', features: packs.flatMap(boundsOf).map(([w, s, e, n]) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'Polygon' as const, coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } })) } });
  add({ id: PREFIX + 'land', type: 'fill', source: PREFIX + 'land', paint: { 'fill-color': LAND } });
  // The most detailed area lies on top.
  const parts = [...packs].sort((a, b) => a.maxZoom - b.maxZoom).flatMap((p) => boundsOf(p).map((bounds, i) => ({ p, bounds, id: PREFIX + p.id + '-' + i })));
  for (const { p, bounds, id } of parts) map.addSource(id, { type: 'vector', tiles: [location.origin + '/api/offline/tiles/' + p.id + '/{z}/{x}/{y}'], minzoom: MIN_ZOOM, maxzoom: p.maxZoom, bounds, attribution: CREDIT });
  for (const list of [GROUND, LABELS]) for (const { id } of parts) list.forEach(({ from, ...l }, i) => add({ ...l, id: id + '-' + l.type + i, source: id, 'source-layer': from }));
}
