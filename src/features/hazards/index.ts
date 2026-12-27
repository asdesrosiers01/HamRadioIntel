import type { HeatReply, HmsReply, LightningReply, Settings, SmokeReply } from '../../../shared/features/hazards.ts';
import { ago, dot, lines, pt, range, raster, vector, type Handle } from '../../map/kit.ts';
import { api, getState } from '../../store.ts';
import type { ClientFeature } from '../types.ts';
import { HazardsPanel } from './HazardsPanel.tsx';

const utc = (t: number) => new Date(t).toISOString().slice(11, 16);
const day = (t: number) => new Date(t).toISOString().slice(0, 10);
/** Tiles that are taken off the map when they are no longer true, so that an old image never stays under "Unavailable". */
const current = (tiles: Parameters<typeof raster>[0]) => (map: Parameters<ReturnType<typeof raster>>[0], id: string): Handle => {
  let h = raster(tiles)(map, id);
  let gone = false;
  return {
    update: async () => {
      try { return await h.update(); } catch (e) { if (!gone) { h.remove(); h = raster(tiles)(map, id); } throw e; }
    },
    remove: () => { gone = true; h.remove(); },
  };
};
const SMOKE = 'https://mapservices.weather.noaa.gov/raster/rest/services/air_quality/ndgd_smoke_sfc_1hr_avg_time/ImageServer/exportImage?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=png32&transparent=true&f=image&time=';
const LIGHTNING = 'https://nowcoast.noaa.gov/geoserver/observations/lightning_detection/ows?service=WMS&version=1.3.0&request=GetMap&layers=ldn_lightning_strike_density&styles=&crs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&transparent=true&time=';
const GREYS = { Light: '#d9d9d9', Medium: '#a6a6a6', Heavy: '#6e6e6e' };

export const feature: ClientFeature = {
  id: 'hazards',
  panels: [{ slot: 'now', order: 30, title: 'Hazards near you', View: HazardsPanel }],
  layers: [
    { id: 'lightning', name: 'Lightning', group: 'Weather and air', every: 300, sections: ['hazards'], credit: 'NOAA nowCOAST / NWS Ocean Prediction Center', about: '15-minute strike density on an 8 km grid. Not a safety warning.',
      legend: [{ color: '#ffffcc', label: 'Few strikes' }, { color: '#ffa400', label: 'More' }, { color: '#bc0025', label: 'Many' }],
      make: current(async () => {
        const r = await api<LightningReply>('hazards/lightning');
        // The time alone does not show that the images can be had: the check near the station may just have failed.
        if (r.time === null || r.state === 'unknown') throw new Error(r.reason);
        const old = (Date.now() - r.time) / 60000;
        if (old > (getState().settings.hazards as Settings).maxFrameMinutes) throw new Error('The newest image is ' + Math.round(old) + ' minutes old');
        return { tiles: [LIGHTNING + new Date(r.time).toISOString()], maxzoom: 9, note: 'Strikes ' + utc(r.time - 15 * 60000) + '-' + utc(r.time) + ' UTC' };
      }) },
    { id: 'smoke', name: 'Forecast smoke', group: 'Weather and air', every: 1800, credit: 'National Weather Service', about: 'Smoke near the ground forecast for this hour. United States.',
      make: current(async () => {
        const r = await api<SmokeReply>('hazards/smoke');
        return { tiles: [SMOKE + r.time], maxzoom: 9, note: 'Forecast issued ' + ago(r.issued) + (r.missing.length ? '. None for ' + r.missing.join(', ') : '') };
      }) },
    { id: 'hms', name: 'Smoke seen by satellite', group: 'Weather and air', every: 3600, credit: 'NOAA/NESDIS HMS', about: 'Smoke seen from above by satellite. It does not show air quality at the ground.',
      legend: Object.entries(GREYS).map(([label, color]) => ({ color, label })),
      make: vector([{ slot: 'fill', type: 'fill', click: true, paint: { 'fill-color': ['match', ['get', 'k'], 'Heavy', GREYS.Heavy, 'Medium', GREYS.Medium, GREYS.Light], 'fill-opacity': 0.45 } }], async () => {
        const r = await api<HmsReply>('hazards/hms');
        const problem = r.stale ? 'The newest smoke map could not be read, so smoke may be missing. The last one read is from ' + r.day + '.' : '';
        return { problem, features: r.features.map((f) => {
          const { density, start, end, satellite } = f.properties;
          return { ...f, properties: { k: density, t: density + ' smoke', d: lines(day(start) + ' ' + utc(start) + ' to ' + (day(end) === day(start) ? '' : day(end) + ' ') + utc(end) + ' UTC', satellite, 'Seen from above, not at the ground') } };
        }) };
      }) },
    { id: 'hotspots', name: 'Satellite heat spots', group: 'Weather and air', every: 3600, sections: ['hazards'], credit: 'NASA FIRMS', about: 'Hot places seen by the NOAA-20 satellite. They can be fires, but also gas flares, industry or hot ground. Contiguous United States and Hawaii only.',
      make: vector([dot('#e76624', 3.5, { 'circle-stroke-width': 1 })], async () => {
        const r = await api<HeatReply>('hazards/heat');
        return { problem: r.stale ? 'Newer heat spots could not be read. The newest are from ' + ago(r.newest) + '.' : '', features: r.spots.map((s) =>
          pt(s.lon, s.lat, { t: 'Satellite heat spot', d: lines('Seen ' + ago(s.time) + (s.daylight ? ', by day' : ', by night'), s.confidence && 'Confidence: ' + s.confidence, s.mw !== null && 'Heat output: ' + s.mw + ' MW', range(s)) })) };
      }) },
  ],
};
