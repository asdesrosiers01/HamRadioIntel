import type { ImageSource, Map as MlMap } from 'maplibre-gl';
import { ALL_BANDS, BEACONS, BEACON_FREQS, HF_BANDS, MODES, bandOf, beaconOn } from '../../shared/bands.ts';
import { reliability } from '../../shared/propagation.ts';
import { circle, destination, distanceKm, greatCircle, subsolar, sublunar, toGrid, unwrap } from '../../shared/geo.ts';
import { api, getState } from '../store.ts';
import { loadSats } from '../sats.ts';
import { nightImage, ramp, WORLD, type RGBA } from './overlay.ts';
import { AIRPORTS, AIR_ROUTES, CHOKEPOINTS } from './static.ts';
import { FEATURES } from '../features/index.ts';
import { ago, clustered, dot, gibs, gridLayer, halo, here, isLine, isPoint, label, lines, ln, notPoint, pt, range, raster, satellites, tag, vector, type F, type Handle, type Spec } from './kit.ts';

export type LayerDef = {
  id: string; name: string; group: string; about: string; credit?: string;
  /** Seconds between refreshes; also refreshed when the map moves (onMove) or a chosen setting changes (uses). */
  every?: number; tickMs?: number; onMove?: boolean; uses?: ('band' | 'vband' | 'mode')[];
  /** Settings sections it reads; refreshed when one changes. */
  sections?: string[];
  /** Live events that change it, by the name the server gives to push(). It is refreshed at most once a second. */
  events?: string[];
  legend?: { color: string; label: string }[];
  make: (map: MlMap, id: string) => Handle;
};

const bandColor = ['match', ['get', 'b'], ...ALL_BANDS.flatMap((b) => [b.id, b.color]), '#9c9c9c'];
const bandLegend = HF_BANDS.map((b) => ({ color: b.color, label: b.id }));
const BLUE: Record<number, RGBA> = { 100: [204, 227, 253, 255], 400: [51, 140, 237, 240], 700: [14, 61, 126, 190] };
const mhzText = (khz: number) => (khz / 1000).toFixed(4) + ' MHz';

const spotLines = (rows: any[]): F[] => {
  // Keep the newest report for each pair and band.
  const seen = new Set<string>();
  const out: F[] = [];
  for (const s of [...rows].sort((a, b) => b.time - a.time)) {
    const k = [s.tx, s.rx, s.band].join();
    if (seen.has(k) || out.length > 1200) continue;
    seen.add(k);
    const a = { lat: s.txLat, lon: s.txLon };
    const b = { lat: s.rxLat, lon: s.rxLon };
    const p = { b: s.band, t: s.tx + ' heard by ' + s.rx, d: lines(s.mhz.toFixed(4) + ' MHz ' + s.mode + (s.snr === null ? '' : ', ' + s.snr + ' dB'), Math.round(distanceKm(a, b)).toLocaleString() + ' km', ago(s.time)) };
    out.push(ln(greatCircle(a, b, 40), p));
    const far = distanceKm(here(), a) > distanceKm(here(), b) ? a : b;
    out.push(pt(far.lon, far.lat, p));
  }
  return out;
};
const spotStyle: Spec[] = [
  { slot: 'line', type: 'line', paint: { 'line-color': bandColor, 'line-width': 1.3, 'line-opacity': 0.55 }, filter: isLine },
  { ...dot(bandColor, 3.5), filter: isPoint },
];
const reports = async (who: 'mine' | 'area') => {
  const r = await Promise.allSettled([api<any[]>('spots/psk?who=' + who), api<any[]>('spots/wspr?who=' + who)]);
  if (r.every((x) => x.status === 'rejected')) throw new Error('PSK Reporter and WSPR.live are both unavailable');
  return r.flatMap((x) => (x.status === 'fulfilled' ? x.value : []));
};
const viewNm = (map: MlMap) => {
  const b = map.getBounds();
  return distanceKm({ lat: b.getNorth(), lon: b.getEast() }, { lat: b.getSouth(), lon: b.getWest() }) / 1.852 / 2;
};
const k = (v: string) => ['==', ['get', 'k'], v];
const DISASTER: Record<string, string> = { TC: 'Tropical cyclone', EQ: 'Earthquake', FL: 'Flood', VO: 'Volcano', DR: 'Drought', WF: 'Wildfire' };

const ON_AIR: LayerDef[] = [
  { id: 'station', name: 'My station', group: 'On the air', about: 'Your location, distance rings, and the direction each antenna runs or points.',
    make: vector([
      { slot: 'line', type: 'line', paint: { 'line-color': '#f2b84b', 'line-width': 1, 'line-opacity': 0.3 }, filter: k('ring') },
      { slot: 'line', type: 'line', paint: { 'line-color': '#f2b84b', 'line-width': 1.6, 'line-opacity': 0.8, 'line-dasharray': [4, 2] }, filter: k('beam') },
      { ...dot('#f2b84b', 7), filter: k('me') }, { ...tag(), filter: k('me') },
    ], async () => {
      const s = here();
      return [
        ...[1000, 2000, 3000, 5000, 10000].map((km) => ln(circle(s, km), { k: 'ring' })),
        ...s.antennas.filter((a) => a.azimuthDeg !== undefined).map((a) => ln(greatCircle(s, destination(s, a.azimuthDeg!, 9000)), { k: 'beam' })),
        pt(s.lon, s.lat, { k: 'me', n: s.callsign, t: s.callsign, d: lines(s.place, 'Grid ' + toGrid(s.lat, s.lon), ...s.antennas.map((a) => a.name)) }),
      ];
    }) },
  { id: 'mine', name: 'My signals', group: 'On the air', every: 330, legend: bandLegend, credit: 'PSK Reporter; WSPR.live', about: 'Stations that heard you, or that you heard: 6 hours of PSK Reporter and 24 hours of WSPR.',
    make: vector(spotStyle, async () => spotLines(await reports('mine'))) },
  { id: 'area', name: 'Signals from my area', group: 'On the air', every: 330, uses: ['band'], legend: bandLegend, credit: 'PSK Reporter; WSPR.live', about: 'What stations within about 150 km are working now on the selected band. The best real-world check on propagation.',
    make: vector(spotStyle, async () => spotLines((await reports('area')).filter((s) => s.band === getState().band))) },
  { id: 'decodes', name: 'WSJT-X decodes', group: 'On the air', every: 60, events: ['decode'], about: 'Stations decoded by WSJT-X on this computer. Turn the link on under Setup.',
    make: vector([dot('#338ced', 5), tag()], async () => getState().decodes.filter((d) => d.lat !== null).map((d) =>
      pt(d.lon!, d.lat!, { n: d.call, t: d.call, d: lines(d.message, d.snr + ' dB', range({ lat: d.lat!, lon: d.lon! }), ago(d.time)) }))) },
  { id: 'log', name: 'My logbook', group: 'On the air', every: 300, credit: 'Your ADIF file', about: 'Contacts from an imported ADIF log. Import one under Setup.',
    make: vector([dot(bandColor, 4)], async () => (await api<any[]>('log')).filter((q) => q.lat !== null && q.lon !== null).slice(0, 20000).map((q) =>
      pt(q.lon, q.lat, { b: q.band, t: q.call, d: lines([q.band, q.mode].join(' '), new Date(q.time).toISOString().slice(0, 16).replace('T', ' ') + ' UTC', q.country, range(q)) }))) },
  { id: 'dx', name: 'DX spots', group: 'On the air', every: 60, credit: 'DX Summit', about: 'Latest DX cluster spots. Positions are the centre of the country or call area.',
    make: vector([dot(bandColor, 5), tag()], async () => (await api<any[]>('dx')).map((s) =>
      pt(s.lon, s.lat, { b: s.band, n: s.call, t: s.call, d: lines(mhzText(s.khz), s.info, s.country, 'Spotted by ' + s.de + ', ' + ago(s.time), range(s)), mhz: s.khz / 1000, info: s.info }))) },
  { id: 'pota', name: 'Parks on the Air', group: 'On the air', every: 60, credit: 'pota.app', about: 'Live park activations.',
    make: vector([dot('#0aac23', 5.5), tag(['get', 'n'], 3)], async () => (await api<any[]>('pota')).map((s) =>
      pt(s.lon, s.lat, { n: s.call, t: s.call + ' at ' + s.ref, d: lines(s.name + ', ' + s.where, mhzText(s.khz) + ' ' + s.mode, s.note, ago(s.time), range(s)), mhz: s.khz / 1000, mode: s.mode, u: 'https://pota.app/#/park/' + encodeURIComponent(s.ref) }))) },
  { id: 'sota', name: 'Summits on the Air', group: 'On the air', every: 60, credit: 'DX Summit', about: 'Summit references seen in DX cluster spots, placed at the country, not the peak. A partial list: SOTA does not let AI-written apps use its API without approval.',
    make: vector([dot('#e76624', 5.5), tag()], async () => (await api<any[]>('summits')).map((s) =>
      pt(s.lon, s.lat, { n: s.call, t: s.call + ' on ' + s.summit, d: lines(mhzText(s.khz), s.info, ago(s.time)), mhz: s.khz / 1000, info: s.info }))) },
  { id: 'heat', name: 'Activity heat map', group: 'On the air', every: 600, uses: ['band'], credit: 'WSPR.live', about: 'Where WSPR signals on the selected band came from in the last 30 minutes.',
    make: vector([{ slot: 'fill', type: 'heatmap', paint: {
      'heatmap-weight': ['interpolate', ['linear'], ['ln', ['get', 'w']], 0, 0.05, 7, 1], 'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 0, 12, 5, 45], 'heatmap-opacity': 0.75,
      'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(14,61,126,0)', 0.15, '#0e3d7e', 0.4, '#1b64be', 0.7, '#519ced', 1, '#cce3fd'] } }],
    async () => (await api<any[]>('spots/heat?band=' + getState().band)).map(([lat, lon, w]) => pt(lon, lat, { w: Number(w) }))) },
  { id: 'beacons', name: 'NCDXF beacons', group: 'On the air', every: 10, uses: ['band'], credit: 'NCDXF/IARU', about: 'The 18 international beacons. The large dot is scheduled to transmit now on the selected band (20, 17, 15, 12 or 10 m).',
    make: vector([dot(['case', ['get', 'on'], '#f2b84b', '#9c9c9c'], ['case', ['get', 'on'], 9, 4]), tag()], async () => {
      const fi = BEACON_FREQS.findIndex((f) => bandOf(f)?.id === getState().band);
      const on = fi < 0 ? -1 : beaconOn(fi, Date.now());
      return BEACONS.map(([c, lat, lon, place], i) => pt(lon, lat, { on: i === on, n: c, t: c, d: lines(place, range({ lat, lon }), i === on && 'On the air now, ' + BEACON_FREQS[fi] + ' MHz'), ...(fi >= 0 ? { mhz: BEACON_FREQS[fi], mode: 'CW' } : {}) }));
    }) },
  { id: 'repeaters', name: 'Repeaters', group: 'On the air', credit: 'hearham.com', about: 'Open repeater listings worldwide. Check locally before relying on one. Export nearby ones for programming under Setup.',
    make: vector(clustered('#1757ac', dot(['case', ['get', 'up'], '#6aabf1', '#666666'], 4.5), 8), async () => (await api<any[]>('repeaters')).map((r) =>
      pt(r.lon, r.lat, { up: r.up, n: r.call, t: r.call + ' ' + r.mhz.toFixed(4), d: lines(r.city, r.mode + (r.offset ? ', offset ' + (r.offset > 0 ? '+' : '') + r.offset.toFixed(2) + ' MHz' : ''), r.tone && 'Tone ' + r.tone, r.group && r.group + ' ' + r.node, !r.up && 'Listed as off the air', range(r)) })),
    { cluster: true, clusterRadius: 45, clusterMaxZoom: 8 }) },
  { id: 'mesh', name: 'MeshCore nodes', group: 'On the air', every: 3600, credit: 'MeshCore map', about: 'Nodes seen in the last 30 days that share a position on the public MeshCore map, plus contacts from your own radio. Live packets are under Radios.',
    legend: [{ color: '#338ced', label: 'Companion' }, { color: '#e76624', label: 'Repeater' }, { color: '#00a888', label: 'Room or sensor' }],
    make: vector(clustered('#474747', dot(['match', ['get', 'y'], 1, '#338ced', 2, '#e76624', '#00a888'], 4.5), 9), async () => {
      const [pub, eq] = await Promise.all([api<any[]>('mesh'), api('equipment')]);
      return [...pub, ...eq.mesh.contacts.filter((c: any) => c.lat || c.lon)].map((m) =>
        pt(m.lon, m.lat, { y: m.type, n: m.name, t: m.name || m.key, d: lines(['', 'Companion', 'Repeater', 'Room server', 'Sensor'][m.type], m.mhz && m.mhz + ' MHz, SF' + m.sf + ', ' + m.bw + ' kHz', 'Last advert ' + ago(m.time), range(m)) }));
    }, { cluster: true, clusterRadius: 40, clusterMaxZoom: 9 }) },
];

const PROPAGATION: LayerDef[] = [
  { id: 'prop', name: 'HF coverage from my station', group: 'Propagation', every: 300, uses: ['band', 'mode'], credit: 'App model; KC2G/GIRO; NOAA', about: 'The chance that one home station, picked at random, copies you now on the selected band and mode, with your power and antenna. Blank below 5%. An estimate; see its score under Conditions.',
    legend: [{ color: '#0e3d7e', label: '5%' }, { color: '#338ced', label: '30%' }, { color: '#cce3fd', label: '65%' }],
    make: gridLayer(() => api('prop/grid?band=' + getState().band), () => { const { mode, band } = getState(); const mhz = HF_BANDS.find((b) => b.id === band)!.mhz; const color = ramp([[0.05, BLUE[700]], [0.3, BLUE[400]], [0.65, BLUE[100]]]); return (snr) => color(reliability(snr, MODES[mode], mhz)); }) },
  { id: 'muf', name: 'Maximum usable frequency', group: 'Propagation', every: 900, credit: 'KC2G; GIRO', about: 'Highest frequency for a 3,000 km F2 hop, from live ionosondes. Contours by KC2G.',
    make: vector([
      { slot: 'line', type: 'line', click: true, paint: { 'line-color': ['interpolate', ['linear'], ['get', 'v'], 5, '#1757ac', 14, '#338ced', 28, '#cce3fd'], 'line-width': 2 } },
      { slot: 'line', type: 'symbol', layout: label(['concat', ['to-string', ['get', 'v']], ' MHz'], 11, { 'symbol-placement': 'line' }), paint: halo() },
    ], async () => {
      const g = await api('geo/muf');
      return g.features.map((f: any) => { const v = parseFloat(f.properties['level-value'] ?? f.properties.title ?? f.properties.level); return { ...f, properties: { v, t: 'MUF ' + v + ' MHz', d: 'For a 3,000 km path' } }; });
    }) },
  { id: 'sondes', name: 'Ionosondes', group: 'Propagation', every: 600, credit: 'GIRO via KC2G', about: 'Live ionosonde stations, labelled with measured MUF in MHz.',
    make: vector([dot('#338ced', 5), tag()], async () => (await api<any[]>('soundings')).map((s) =>
      pt(s.lon, s.lat, { n: s.mufd.toFixed(1), t: s.name, d: lines('MUF ' + s.mufd.toFixed(1) + ' MHz', 'foF2 ' + s.fof2.toFixed(1) + ' MHz', ago(s.time)) }))) },
  { id: 'aurora', name: 'Aurora forecast', group: 'Propagation', every: 300, credit: 'NOAA SWPC OVATION', about: 'Chance of aurora overhead, 30 to 90 minutes ahead.',
    legend: [{ color: '#0d5c2a', label: '10%' }, { color: '#53c556', label: '50%' }, { color: '#f2b84b', label: '90%' }],
    make: gridLayer(async () => { const g = await api('aurora'); return { grid: g, note: g.here > 0 ? g.here + '% overhead at your station' : 'None overhead at your station' }; },
      () => ramp([[4, [13, 92, 42, 60]], [20, [13, 92, 42, 200]], [50, [83, 197, 86, 235]], [90, [242, 184, 75, 255]]])) },
  { id: 'drap', name: 'D-layer absorption', group: 'Propagation', every: 300, credit: 'NOAA SWPC D-RAP', about: 'HF fadeout from solar flares and protons: frequencies below the value lose at least 1 dB. Blank when the sun is quiet.',
    legend: [{ color: '#5c1f1f', label: '3 MHz' }, { color: '#dc3c3d', label: '15 MHz' }, { color: '#f7b5b0', label: '30 MHz' }],
    make: gridLayer(async () => { const g = await api('drap'); return { grid: g, note: g.message }; }, () => ramp([[2, [92, 31, 31, 120]], [15, [220, 60, 61, 210]], [30, [247, 181, 176, 235]]])) },
  { id: 'cover', name: 'VHF/UHF coverage', group: 'Propagation', uses: ['vband'], sections: ['reach-building'], credit: 'AWS Terrain Tiles; app model', about: 'Expected signal at a mobile within 100 km, from real terrain, your antenna height and power. Repeaters on hills reach further.',
    legend: [{ color: '#0e3d7e', label: 'Fringe' }, { color: '#338ced', label: 'Good' }, { color: '#cce3fd', label: 'Strong' }],
    make: gridLayer(async () => { const c = await api('coverage?band=' + getState().vband); return { grid: c.grid, note: 'Ground ' + c.groundM + ' m, antenna ' + c.antennaM + ' m above it.' + (c.building ? ' Your building is included.' : '') }; },
      () => ramp([[-119, BLUE[700]], [-100, BLUE[400]], [-75, BLUE[100]]])) },
  { id: 'duct', name: 'Tropospheric ducting', group: 'Propagation', every: 1800, credit: 'Open-Meteo; app model', about: 'How sharply the lowest 2.5 km of air bends VHF, UHF and 900 MHz signals within about 400 km. Weather-model layers are coarse, so shallow ducts are missed.',
    legend: [{ color: '#6b3a12', label: 'Enhanced' }, { color: '#e76624', label: 'Strong' }, { color: '#ffd9c2', label: 'Ducting' }],
    make: gridLayer(async () => { const d = await api('ducting'); return { grid: { ...d.grid, values: d.grid.values.map((v: number | null) => (v === null ? null : -v)) }, note: d.summary + ' at your station' }; },
      () => ramp([[60, [107, 58, 18, 110]], [100, [231, 102, 36, 210]], [157, [255, 217, 194, 240]]])) },
];

const SKY: LayerDef[] = [
  { id: 'night', name: 'Day and night', group: 'Sky', every: 60, credit: 'NASA Black Marble', about: 'Live terminator with twilight. City lights appear on the wall map and the Earth base map.',
    make: (map, id) => {
      let gone = false;
      return {
        update: async () => {
          const s = getState();
          const url = await nightImage(subsolar(Date.now()), s.wall || s.base === 'earth');
          if (gone) return;
          const src = map.getSource(id) as ImageSource | undefined;
          if (src) src.updateImage({ url, coordinates: WORLD });
          else {
            map.addSource(id, { type: 'image', url, coordinates: WORLD });
            map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-fade-duration': 0 } }, 'slot-raster');
          }
        },
        remove: () => { gone = true; if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); },
      };
    } },
  { id: 'sunmoon', name: 'Sun and moon', group: 'Sky', every: 30, about: 'Where the sun and moon are overhead, and the line where the moon is on the horizon. Stations inside the line can see the moon.',
    make: vector([
      { slot: 'line', type: 'line', paint: { 'line-color': '#c9d3e0', 'line-width': 1.2, 'line-dasharray': [1, 3], 'line-opacity': 0.8 }, filter: isLine },
      { ...dot(['match', ['get', 'n'], 'Sun', '#f2b84b', '#c9d3e0'], 9), filter: isPoint }, { ...tag(), filter: isPoint },
    ], async () => {
      const s = subsolar(Date.now());
      const m = sublunar(Date.now());
      return [
        pt(s.lon, s.lat, { n: 'Sun', t: 'Sun overhead', d: s.lat.toFixed(1) + '°, ' + s.lon.toFixed(1) + '°' }),
        pt(m.lon, m.lat, { n: 'Moon', t: 'Moon overhead', d: lines(Math.round(m.illumination * 100) + '% lit, ' + (m.waxing ? 'waxing' : 'waning'), Math.round(m.distanceKm).toLocaleString() + ' km away') }),
        // Lunar parallax pulls the visible edge in by about one degree.
        ln(circle(m, 9900)),
      ];
    }) },
  { id: 'iss', name: 'International Space Station', group: 'Sky', every: 7200, tickMs: 1000, credit: 'CelesTrak', about: 'Live position, footprint, the last 30 minutes of track and the next orbit.',
    make: satellites(async () => (await loadSats('stations')).filter((s) => s.id === 25544), { color: '#f2b84b', radius: 7, label: true, trails: () => true, hint: 'See Sky for times and frequencies' }) },
  { id: 'amsat', name: 'Amateur satellites', group: 'Sky', every: 7200, tickMs: 2000, credit: 'CelesTrak; SatNOGS', about: 'All amateur satellites. Tracks and footprints are drawn for the ones you follow; choose them under Sky.',
    make: satellites(async () => (await loadSats('amateur')).filter((s) => s.id !== 25544), { color: '#00a888', radius: 5, label: true, trails: (s) => here().notify.satellites.includes(s.name), hint: 'See Sky for times and frequencies' }) },
  { id: 'starlink', name: 'Starlink satellites', group: 'Sky', every: 7200, tickMs: 6000, credit: 'CelesTrak', about: 'Every Starlink satellite, updated every few seconds.',
    make: satellites(() => loadSats('starlink'), { color: '#9887ef', radius: 1.7, label: false, trails: () => false, hint: '' }) },
];

const WEATHER: LayerDef[] = [
  { id: 'radar', name: 'Weather radar', group: 'Weather and air', every: 300, credit: 'RainViewer', about: 'Latest radar mosaic.',
    make: raster(async () => { const r = await api('radar'); const f = r.radar.past.at(-1); return { tiles: [r.host + f.path + '/256/{z}/{x}/{y}/2/1_1.png'], maxzoom: 7, note: 'Radar ' + ago(f.time * 1000) }; }) },
  { id: 'cloudE', name: 'Clouds: Americas', group: 'Weather and air', every: 600, credit: 'NOAA GOES-East via NASA GIBS', about: 'Infrared cloud tops.', make: gibs('GOES-East_ABI_Band13_Clean_Infrared') },
  { id: 'cloudW', name: 'Clouds: Pacific', group: 'Weather and air', every: 600, credit: 'NOAA GOES-West via NASA GIBS', about: 'Infrared cloud tops.', make: gibs('GOES-West_ABI_Band13_Clean_Infrared') },
  { id: 'cloudH', name: 'Clouds: Asia', group: 'Weather and air', every: 600, credit: 'JMA Himawari via NASA GIBS', about: 'Infrared cloud tops.', make: gibs('Himawari_AHI_Band13_Clean_Infrared') },
  { id: 'storms', name: 'Hurricanes and cyclones', group: 'Weather and air', every: 900, credit: 'NASA EONET; NHC', about: 'Active tropical cyclones and their tracks so far.',
    make: vector([
      { slot: 'line', type: 'line', paint: { 'line-color': '#eb6263', 'line-width': 2.5 }, filter: isLine },
      { ...dot(['interpolate', ['linear'], ['get', 'w'], 35, '#d28e05', 64, '#e76624', 113, '#dc3c3d'], ['case', ['has', 'n'], 9, 4]), filter: isPoint }, { ...tag(), filter: isPoint },
    ], async () => {
      const [e, n] = await Promise.all([api<any[]>('eonet'), api('nhc').catch(() => ({ activeStorms: [] }))]);
      const out: F[] = e.filter((x) => x.category === 'severeStorms').flatMap((s) => [
        ln(unwrap(s.track.map((p: any) => [p.lon, p.lat]))),
        ...s.track.map((p: any, i: number) => pt(p.lon, p.lat, { w: p.mag ?? 35, ...(i === s.track.length - 1 ? { n: s.title } : {}), t: s.title, d: lines(p.mag && p.mag + ' ' + p.unit, String(p.date).slice(0, 16).replace('T', ' ') + ' UTC'), u: s.link })),
      ]);
      for (const s of n.activeStorms) out.push(pt(s.longitudeNumeric, s.latitudeNumeric, { w: Number(s.intensity), n: s.name, t: s.name, d: lines(s.intensity + ' kt', s.pressure + ' mb'), u: s.publicAdvisory?.url }));
      return out;
    }) },
  { id: 'alerts', name: 'Severe weather alerts (US)', group: 'Weather and air', every: 180, credit: 'National Weather Service', about: 'Active Severe and Extreme alerts that have a mapped area. Alerts issued by county or zone only are not drawn.',
    make: vector([{ slot: 'fill', type: 'fill', click: true, paint: { 'fill-color': '#dc3c3d', 'fill-opacity': 0.22 } }, { slot: 'line', type: 'line', paint: { 'line-color': '#dc3c3d', 'line-width': 1.4 } }],
      async () => (await api<any[]>('alerts')).map((a) => ({ type: 'Feature', geometry: a.geometry, properties: { t: a.event, d: lines(a.headline, a.area) } }))) },
  { id: 'buoys', name: 'Ocean buoys', group: 'Weather and air', every: 1200, credit: 'NOAA NDBC', about: 'Latest wind, waves, pressure and temperature at sea.',
    make: vector([dot('#6aabf1', 3)], async () => (await api<any[]>('buoys')).map((b) =>
      pt(b.lon, b.lat, { t: 'Station ' + b.id, d: lines(b.wind !== null && 'Wind ' + b.wind + ' m/s' + (b.windDir !== null ? ' from ' + b.windDir + '°' : ''), b.wave !== null && 'Waves ' + b.wave + ' m', b.pressure !== null && b.pressure + ' hPa', b.air !== null && 'Air ' + b.air + ' °C', b.water !== null && 'Water ' + b.water + ' °C') }))) },
  { id: 'aqi', name: 'Air quality index', group: 'Weather and air', every: 3600, onMove: true, credit: 'Copernicus CAMS via Open-Meteo', about: 'US air quality index for the 12 degree area at the centre of the map. Model values, not monitors.',
    legend: [{ color: '#0aac23', label: 'Good (50)' }, { color: '#fbb315', label: 'Moderate (100)' }, { color: '#dc3c3d', label: 'Unhealthy (200)' }],
    make: gridLayer(async (m) => { const c = m.getCenter(); return { grid: (await api('air?lat=' + c.lat.toFixed(1) + '&lon=' + c.lng.toFixed(1))).aqi }; },
      () => ramp([[0, [10, 172, 35, 150]], [50, [10, 172, 35, 190]], [100, [251, 179, 21, 210]], [200, [220, 60, 61, 230]]], false)) },
  { id: 'co', name: 'Carbon monoxide', group: 'Weather and air', credit: 'NASA AIRS', about: 'Carbon monoxide about 5.5 km up, latest monthly average.', make: gibs('AIRS_L3_Carbon_Monoxide_500hPa_Volume_Mixing_Ratio_Monthly_Day') },
  { id: 'ch4', name: 'Methane', group: 'Weather and air', credit: 'NASA AIRS', about: 'Methane about 7 km up, latest monthly average. TEMPO does not measure methane, so this comes from the AIRS instrument.', make: gibs('AIRS_L3_Methane_400hPa_Volume_Mixing_Ratio_Monthly_Day') },
  { id: 'no2', name: 'TEMPO nitrogen dioxide', group: 'Weather and air', every: 1800, credit: 'NASA TEMPO', about: 'Traffic and industrial pollution over North America, in daylight.', make: gibs('TEMPO_L3_NO2_Vertical_Column_Troposphere') },
  { id: 'hcho', name: 'TEMPO formaldehyde', group: 'Weather and air', every: 1800, credit: 'NASA TEMPO', about: 'A marker of smoke and reactive organic gases over North America, in daylight.', make: gibs('TEMPO_L3_Formaldehyde_Vertical_Column') },
];

const AWARENESS: LayerDef[] = [
  { id: 'air', name: 'Aircraft', group: 'Awareness', every: 15, onMove: true, credit: 'adsb.lol; OpenSky', about: 'Live aircraft within 250 nautical miles of the map centre. Coverage over oceans is thin.',
    make: vector([{ slot: 'point', type: 'symbol', click: true, paint: { ...halo(), 'icon-color': ['case', ['!=', ['get', 'e'], ''], '#dc3c3d', '#f2b84b'] },
      layout: label(['step', ['zoom'], '', 7, ['get', 't']], 10, { 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-optional': true, 'icon-image': 'plane', 'icon-rotate': ['get', 'h'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-size': 0.55 }) }],
    async (m) => {
      const c = m.getCenter();
      const r = await api('aircraft?lat=' + c.lat.toFixed(1) + '&lon=' + c.lng.toFixed(1) + '&nm=' + Math.round(viewNm(m)));
      return r.aircraft.map((a: any) => pt(a.lon, a.lat, { h: a.track, e: a.emergency, t: a.flight, d: lines(a.type, a.alt === 0 ? 'On the ground' : a.alt !== null && a.alt.toLocaleString() + ' ft', a.kt !== null && Math.round(a.kt) + ' kt', a.squawk && 'Squawk ' + a.squawk, a.emergency && 'Emergency: ' + a.emergency) }));
    }) },
  { id: 'csg', name: 'Carrier strike groups', group: 'Awareness', every: 21600, credit: 'USNI News Fleet Tracker', about: 'US carriers, placed at the middle of the sea named in the public weekly USNI report. Region only, and sometimes weeks old. Not a tracked position.',
    make: (map, id) => {
      let note = '';
      const h = vector([dot('#c9d3e0', 7), tag()], async () => {
        const r = await api('fleet');
        note = r.published ? 'Report from ' + new Date(r.published).toISOString().slice(0, 10) : '';
        return r.groups.map((g: any, i: number) => { const p = destination(g, i * 137, 220); return pt(p.lon, p.lat, { n: g.hull, t: g.ship + ' (' + g.hull + ')', d: lines(g.region, 'Approximate region only', note), u: r.link }); });
      })(map, id);
      return { ...h, update: async () => ((await h.update()) ? note : 0) };
    } },
  { id: 'disasters', name: 'Disasters', group: 'Awareness', every: 900, credit: 'GDACS', about: 'Current global disaster alerts: storms, floods, quakes, volcanoes, droughts and fires. Larger dots are more serious.',
    make: vector([dot(['match', ['get', 'l'], 'Red', '#dc3c3d', 'Orange', '#f18a59', '#0aac23'], ['match', ['get', 'l'], 'Red', 9, 'Orange', 7, 4.5])], async () => (await api<any[]>('gdacs')).map((e) =>
      pt(e.lon, e.lat, { l: e.level, t: DISASTER[e.type] ?? 'Event', d: lines(e.level && e.level + ' alert', e.title), u: e.link }))) },
  { id: 'quakes', name: 'Earthquakes', group: 'Awareness', every: 300, credit: 'USGS', about: 'Magnitude 2.5 and up, last 24 hours.',
    make: vector([dot('#e24d8b', ['interpolate', ['linear'], ['get', 'm'], 2.5, 3, 7, 18], { 'circle-opacity': 0.7 })], async () => (await api('quakes')).features.map((q: any) =>
      pt(q.geometry.coordinates[0], q.geometry.coordinates[1], { m: q.properties.mag, t: 'M ' + Number(q.properties.mag).toFixed(1), d: lines(q.properties.place, Math.round(q.geometry.coordinates[2]) + ' km deep', ago(q.properties.time)), u: q.properties.url }))) },
  { id: 'cables', name: 'Submarine cables', group: 'Awareness', credit: 'TeleGeography, CC BY-NC-SA', about: 'Undersea data cables, and their landing points as you zoom in.',
    make: vector([
      { slot: 'line', type: 'line', click: true, paint: { 'line-color': ['get', 'color'], 'line-width': 1.4, 'line-opacity': 0.75 }, filter: notPoint },
      { ...dot('#efefef', 2.5), minzoom: 4, filter: isPoint },
    ], async () => {
      const [c, l] = await Promise.all([api('geo/cables'), api('geo/landings')]);
      return [...c.features.map((f: any) => ({ ...f, properties: { color: f.properties.color, t: f.properties.name, d: 'Submarine cable' } })), ...l.features.map((f: any) => ({ ...f, properties: { t: f.properties.name, d: 'Cable landing' } }))];
    }) },
  { id: 'lanes', name: 'Shipping lanes', group: 'Awareness', credit: 'Shipping-Lanes dataset, CC BY 4.0', about: 'Major, middle and minor commercial sea routes.',
    make: vector([{ slot: 'line', type: 'line', paint: { 'line-color': '#00a888', 'line-width': ['match', ['get', 'Type'], 'Major', 2.4, 'Middle', 1.3, 0.7], 'line-opacity': 0.65 } }], () => api('geo/lanes')) },
  { id: 'airways', name: 'Ocean air routes', group: 'Awareness', about: 'Great circles between busy intercontinental city pairs. Actual tracks shift daily with the winds.',
    make: vector([{ slot: 'line', type: 'line', click: true, paint: { 'line-color': '#9887ef', 'line-width': 1.4, 'line-opacity': 0.7 } }], async () => AIR_ROUTES.map(([a, b, ocean]) => {
      const [A, B] = [AIRPORTS[a], AIRPORTS[b]].map(([lat, lon]) => ({ lat, lon }));
      return ln(greatCircle(A, B), { t: a + ' to ' + b, d: lines(ocean, Math.round(distanceKm(A, B)).toLocaleString() + ' km') });
    })) },
  { id: 'choke', name: 'Strategic straits', group: 'Awareness', about: 'Straits and canals that carry much of world trade.', make: vector([dot('#d28e05', 5), tag()], async () => CHOKEPOINTS.map(([n, lat, lon, d]) => pt(lon, lat, { n, t: n, d }))) },
  { id: 'people', name: 'Population density', group: 'Awareness', credit: 'NASA SEDAC GPW v4', about: 'People per square kilometre, 2020.', make: gibs('GPW_Population_Density_2020') },
];

const REFERENCE: LayerDef[] = [
  { id: 'grid', name: 'Maidenhead grid', group: 'Reference', onMove: true, about: 'Fields when zoomed out, then squares and subsquares as you zoom in.',
    make: vector([{ slot: 'line', type: 'line', paint: { 'line-color': '#9c9c9c', 'line-width': 0.7, 'line-opacity': 0.55 }, filter: isLine }, { slot: 'line', type: 'symbol', layout: label(['get', 'n'], 13), paint: halo(), filter: isPoint }], async (m) => {
      const z = m.getZoom();
      const [w, h, len] = z < 5 ? [20, 10, 2] : z < 9.5 ? [2, 1, 4] : [1 / 12, 1 / 24, 6];
      const b = m.getBounds();
      const world = len === 2;
      const x0 = world ? -180 : Math.floor(b.getWest() / w) * w;
      const x1 = world ? 180 : Math.ceil(b.getEast() / w) * w;
      const y0 = world ? -90 : Math.max(-85, Math.floor(b.getSouth() / h) * h);
      const y1 = world ? 90 : Math.min(85, Math.ceil(b.getNorth() / h) * h);
      const nx = Math.round((x1 - x0) / w);
      const ny = Math.round((y1 - y0) / h);
      if (nx * ny > 6000) return [];
      const out: F[] = [];
      for (let i = 0; i <= nx; i++) out.push(ln(Array.from({ length: 19 }, (_, j) => [x0 + i * w, y0 + ((y1 - y0) * j) / 18])));
      for (let i = 0; i <= ny; i++) out.push(ln(Array.from({ length: 37 }, (_, j) => [x0 + ((x1 - x0) * j) / 36, y0 + i * h])));
      for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) { const x = x0 + (i + 0.5) * w; const y = y0 + (j + 0.5) * h; out.push(pt(x, y, { n: toGrid(y, x, len) })); }
      return out;
    }) },
  ...(['cq', 'itu'] as const).map((z): LayerDef => ({ id: z, name: z.toUpperCase() + ' zones', group: 'Reference', credit: 'HB9HIL zones, MIT', about: z === 'cq' ? 'The 40 zones used for Worked All Zones and CQ contests.' : 'The 90 ITU broadcasting zones.',
    make: vector([
      { slot: 'line', type: 'line', paint: { 'line-color': z === 'cq' ? '#e24d8b' : '#00a888', 'line-width': 1.2, 'line-opacity': 0.8 }, filter: notPoint },
      { slot: 'line', type: 'symbol', layout: label(['get', 'n'], 15), paint: halo(), filter: isPoint },
    ], async () => {
      const g = await api('geo/' + z);
      return g.features.flatMap((f: any) => { const at = f.properties[z + '_zone_name_loc']; return at ? [f, pt(at[1], at[0], { n: String(f.properties[z + '_zone_number']) })] : [f]; });
    }) })),
  { id: 'borders', name: 'Borders', group: 'Reference', credit: 'Natural Earth', about: 'Countries, and US, Canadian and Australian states.',
    make: vector([{ slot: 'line', type: 'line', paint: { 'line-color': '#8a94a0', 'line-width': ['case', ['get', 'c'], 0.9, 0.4], 'line-opacity': 0.7 } }], async () => {
      const [a, b] = await Promise.all(['ne_50m_admin_0_boundary_lines_land', 'ne_50m_admin_1_states_provinces_lines'].map((f) => fetch('/geo/' + f + '.json').then((r) => r.json())));
      return [...a.features.map((f: any) => ({ ...f, properties: { c: true } })), ...b.features.map((f: any) => ({ ...f, properties: { c: false } }))];
    }) },
];
export const LAYERS: LayerDef[] = [...ON_AIR, ...PROPAGATION, ...SKY, ...WEATHER, ...AWARENESS, ...REFERENCE, ...FEATURES.flatMap((f) => f.layers ?? [])];
export const GROUPS = [...new Set(LAYERS.map((l) => l.group))];
