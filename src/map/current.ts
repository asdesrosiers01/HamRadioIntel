// The one map on the page. Kept apart from MapView so that panels and features can use it without an
// import loop.
import type { Map as MlMap } from 'maplibre-gl';

let map: MlMap | null = null;
export const getMap = () => map;
export const setMap = (m: MlMap | null) => { map = m; };
export const flyTo = (lat: number, lon: number, zoom = 5) => { map?.flyTo({ center: [lon, lat], zoom }); };
