import type { Map as MlMap } from 'maplibre-gl';
import type { AprsObject, AprsReply, AprsStation, Kind, Settings, Weather } from '../../../shared/features/aprs.ts';
import { circle } from '../../../shared/geo.ts';
import { ago, halo, label, lines, notPoint, isPoint, pt, range, vector, type F, type Handle } from '../../map/kit.ts';
import { api, getState } from '../../store.ts';
import type { ClientFeature } from '../types.ts';
import { AprsPanel } from './AprsPanel.tsx';

const DIRECT = '#2f8cff';
const VIA = '#ffc94d';
const NOT_HEARD = '#8a94a0';
/** Own simple shapes, each drawn in a box of 24 by 24. */
const SHAPES: Record<Kind, [color: string, path: string]> = {
  car: ['#84b9f3', 'M3 15v-4l4-1 2-4h7l3 4 2 1v4zM5 15a2.5 2.5 0 1 0 5 0zM14 15a2.5 2.5 0 1 0 5 0z'],
  house: ['#e9a27c', 'M12 3 21 11h-3v9H6v-9H3z'],
  digipeater: ['#c79bf2', 'M12 2 22 12 12 22 2 12z'],
  weather: ['#6fd3d6', 'M12 2 15 9 22 12 15 15 12 22 9 15 2 12 9 9z'],
  balloon: ['#ff8f9c', 'M12 2a7 7 0 0 1 3 13l-1 2h-4l-1-2a7 7 0 0 1 3-13zM10 18h4v4h-4z'],
  other: ['#d5dbe1', 'M12 5a7 7 0 1 0 .01 0z'],
};
function addShapes(map: MlMap) {
  for (const [kind, [color, path]] of Object.entries(SHAPES)) {
    if (map.hasImage('aprs-' + kind)) continue;
    const c = document.createElement('canvas');
    c.width = c.height = 48;
    const x = c.getContext('2d')!;
    x.scale(2, 2);
    const p = new Path2D(path);
    x.lineWidth = 2;
    x.lineJoin = 'round';
    x.strokeStyle = '#0b0e12';
    x.stroke(p);
    x.fillStyle = color;
    x.fill(p);
    map.addImage('aprs-' + kind, x.getImageData(0, 0, 48, 48), { pixelRatio: 2 });
  }
}

const n = (v: number | null, unit: string, d = 0) => (v === null ? '' : v.toFixed(d) + unit);
const list = (...l: string[]) => l.filter(Boolean).join(', ');
const weatherText = (w: Weather) => lines(
  list(w.tempC === null ? '' : n(w.tempC, ' °C') + ' (' + n(w.tempC * 1.8 + 32, ' °F') + ')', w.humidity === null ? '' : 'humidity ' + w.humidity + '%', n(w.pressureHpa, ' hPa', 1)),
  list(w.windMph === null ? '' : 'Wind ' + n(w.windMph, ' mph') + (w.windDeg === null ? '' : ' from ' + w.windDeg + '°'), w.gustMph === null ? '' : 'gusts ' + n(w.gustMph, ' mph')),
  list(w.rain1hMm === null ? '' : 'Rain ' + n(w.rain1hMm, ' mm in 1 h', 1), w.rain24hMm === null ? '' : 'rain ' + n(w.rain24hMm, ' mm in 24 h', 1), w.rainTodayMm === null ? '' : 'rain ' + n(w.rainTodayMm, ' mm today', 1)),
);
/** How a station, or the sender of an object, was heard. */
export const howHeard = (s: AprsStation) => {
  const when = s.radioAt === null ? '' : ', ' + ago(s.radioAt);
  if (s.heard === 'relayed') return 'Not heard itself: ' + s.via + when;
  if (!s.heard) return list('Internet only', s.gate);
  return 'Heard by your receiver ' + (s.heard === 'direct' ? 'direct' : s.via) + when;
};
const details = (s: AprsStation | AprsObject) => lines(
  'from' in s && 'Object sent by ' + s.from,
  'from' in s ? 'Sender: ' + howHeard(s) : howHeard(s),
  s.positionAt !== null && 'Position from ' + ago(s.positionAt) + (s.ambiguityKm ? ', known to about ' + s.ambiguityKm.toFixed(1) + ' km' : ''),
  range({ lat: s.lat!, lon: s.lon! }),
  list(n(s.speedKt, ' kt'), n(s.course, '°'), s.altM === null ? '' : s.altM.toLocaleString() + ' m high'),
  s.rangeKm !== null && 'States a range of ' + s.rangeKm.toFixed(0) + ' km',
  s.weather && weatherText(s.weather),
  s.comment, s.status,
);
/** What the map draws. All text is passed on as text; the pop-up never reads it as HTML. */
export function draw(r: Pick<AprsReply, 'stations' | 'objects'>, fadeMinutes: number, now = Date.now()): F[] {
  const out: F[] = [];
  // The newest come first in the reply and are drawn last, on top.
  for (const s of [...r.objects, ...r.stations].reverse()) {
    if (s.lat === null || s.lon === null) continue;
    const o = now - (s.positionAt ?? 0) > fadeMinutes * 60000 ? 0.4 : 1;
    // An object is never marked as heard: only its sender was.
    const heard = 'from' in s ? '' : s.heard === 'direct' || s.heard === 'via' ? s.heard : '';
    const p = { n: s.call, t: s.call, d: details(s), kind: s.kind, heard, o };
    if (s.ambiguityKm && Math.abs(s.lat) < 80) out.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [circle({ lat: s.lat, lon: s.lon }, s.ambiguityKm, 48)] }, properties: p });
    out.push(pt(s.lon, s.lat, p));
  }
  return out;
}

const shapes = vector([
  { slot: 'line', type: 'line', filter: notPoint, paint: { 'line-color': NOT_HEARD, 'line-width': 1, 'line-opacity': 0.6, 'line-dasharray': [3, 3] } },
  { slot: 'point', type: 'circle', filter: ['all', isPoint, ['!=', ['get', 'heard'], '']], paint: {
    'circle-radius': 12, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-width': 2.5, 'circle-stroke-opacity': ['get', 'o'], 'circle-stroke-color': ['match', ['get', 'heard'], 'direct', DIRECT, VIA] } },
  { slot: 'point', type: 'symbol', click: true, filter: isPoint, layout: { 'icon-image': ['concat', 'aprs-', ['get', 'kind']], 'icon-size': 0.75, 'icon-allow-overlap': true }, paint: { 'icon-opacity': ['get', 'o'] } },
  { slot: 'point', type: 'symbol', filter: isPoint, minzoom: 7, layout: label(['get', 'n'], 11, { 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-optional': true }), paint: { ...halo(), 'text-opacity': ['get', 'o'] } },
], async () => {
  const s = getState().settings.aprs as Settings;
  const r = await api<AprsReply>('aprs');
  const off = !s.isOn && !s.kissOn;
  return { features: draw(r, s.fadeMinutes), problem: r.down?.length && !off ? r.down.join(' and ') + (r.down.length > 1 ? ' are' : ' is') + ' not connected. See Radios.' : '' };
});

export const feature: ClientFeature = {
  id: 'aprs',
  panels: [{ slot: 'radios', order: 10, title: 'APRS', View: AprsPanel }],
  layers: [{
    id: 'aprs', name: 'APRS', group: 'On the air', every: 30, sections: ['aprs'], credit: 'APRS-IS volunteers; your receiver',
    about: 'Stations and objects from APRS. A ring marks what your own receiver heard. Turn it on under Setup.',
    legend: [{ color: DIRECT, label: 'Heard direct' }, { color: VIA, label: 'Heard via a digipeater' }, { color: NOT_HEARD, label: 'No ring: Internet only' }],
    make: (map, id): Handle => {
      addShapes(map);
      const h = shapes(map, id);
      return { ...h, update: async () => {
        const count = await h.update();
        const s = getState().settings.aprs as Settings;
        return !s.isOn && !s.kissOn ? 'Off. Turn it on under Setup.' : count;
      } };
    },
  }],
};
