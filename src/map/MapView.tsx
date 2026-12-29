import { useEffect, useRef } from 'react';
import { Map as MlMap, NavigationControl, Popup, ScaleControl, setWorkerUrl, type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { drawSaved, effectiveBase } from '../features/offline/savedMap.ts';
import { tuneCheck } from '../features/privileges/TuneButton.tsx';
import { getState, onBack, onLive, replies, setState, subscribe, tuneRig, type LayerStatus, type State } from '../store.ts';
import { LOCAL, WEB, layerAge } from '../../shared/ages.ts';
import { setMap } from './current.ts';
import { IMAGE_FAILED, SLOTS, clickable, statusOf } from './kit.ts';
import { LAYERS, type LayerDef } from './layers.ts';

setWorkerUrl(workerUrl);
const style: StyleSpecification = {
  version: 8,
  // Without glyphs the labels use the fonts of this device, so they also work offline.
  sources: {
    land: { type: 'geojson', data: '/geo/ne_50m_land.json', attribution: 'Natural Earth' },
    lakes: { type: 'geojson', data: '/geo/ne_50m_lakes.json' },
    earth: { type: 'raster', tiles: ['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg'], tileSize: 256, maxzoom: 8, attribution: 'NASA GIBS' },
    streets: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© OpenStreetMap contributors' },
  },
  layers: [
    { id: 'sea', type: 'background', paint: { 'background-color': '#17212b' } },
    { id: 'base-land', type: 'fill', source: 'land', paint: { 'fill-color': '#35414d' } },
    { id: 'base-coast', type: 'line', source: 'land', paint: { 'line-color': '#5f6e7d', 'line-width': 0.7 } },
    { id: 'base-lakes', type: 'fill', source: 'lakes', paint: { 'fill-color': '#17212b' } },
    { id: 'base-earth', type: 'raster', source: 'earth', layout: { visibility: 'none' } },
    { id: 'base-streets', type: 'raster', source: 'streets', layout: { visibility: 'none' }, paint: { 'raster-saturation': -0.5, 'raster-brightness-max': 0.8 } },
    // Invisible markers that keep imagery under lines and lines under points.
    ...SLOTS.map((s) => ({ id: 'slot-' + s, type: 'background' as const, layout: { visibility: 'none' as const } })),
  ],
};

type Live = { def: LayerDef; handle: ReturnType<LayerDef['make']>; timers: number[]; run: () => Promise<void>; deafen: () => void };
class Manager {
  live = new Map<string, Live>();
  map: MlMap;
  constructor(map: MlMap) { this.map = map; }
  status(id: string, s: LayerStatus) {
    const { age: _, ...rest } = s;
    const age = this.age(id);
    setState({ status: { ...getState().status, [id]: age ? { ...rest, age } : rest } });
  }
  /** Works out the age of a layer, and shows or hides what is drawn. */
  age(id: string): LayerStatus['age'] {
    if (LOCAL.includes(id)) return undefined;
    const age = layerAge(id, replies, Date.now());
    const hidden = !!age?.over && getState().settings.offline?.hideOld !== false;
    const visibility = hidden ? 'none' : 'visible';
    for (const l of this.map.getLayersOrder()) {
      const source = (this.map.getLayer(l) as { source?: string } | undefined)?.source;
      if ((source === id || source === id + '-trail') && (this.map.getLayoutProperty(l, 'visibility') ?? 'visible') !== visibility) this.map.setLayoutProperty(l, 'visibility', visibility);
    }
    return age ? { ...age, hidden } : undefined;
  }
  /** Data grows old without any event, and many layers are seldom refreshed. */
  review() {
    for (const id of this.live.keys()) {
      const s = getState().status[id];
      if (s && JSON.stringify(s.age) !== JSON.stringify(this.age(id))) this.status(id, s);
    }
  }
  /** The program or the Internet can be reached again. Layers without a timer would otherwise stay as they are. */
  async recover() {
    for (const s of ['earth', 'streets', ...WEB]) if (this.map.getSource(s)) this.map.refreshTiles(s);
    const poor = [...this.live.values()].filter((l) => { const s = getState().status[l.def.id]; return s?.age || s?.state === 'error' || s?.state === 'partial'; });
    await Promise.all([0, 1, 2].map(async () => { for (let l = poor.shift(); l; l = poor.shift()) if (this.live.has(l.def.id)) await l.run(); }));
  }
  add(def: LayerDef) {
    let handle: Live['handle'];
    // A layer that cannot be built is reported beside its name; the rest of the map goes on.
    try { handle = def.make(this.map, def.id); } catch (e: any) {
      const failed = String(e?.message ?? e);
      handle = { update: () => Promise.reject(new Error(failed)), remove: () => {} };
    }
    let seq = 0;
    let again = 0;
    const run = async () => {
      const mine = ++seq;
      clearTimeout(again);
      const current = () => mine === seq && this.live.get(def.id)?.handle === handle;
      if (!['ok', 'empty', 'partial'].includes(getState().status[def.id]?.state)) this.status(def.id, { state: 'loading' });
      try {
        const r = await handle.update();
        if (current()) this.status(def.id, statusOf(r));
      } catch (e: any) {
        if (!current()) return;
        this.status(def.id, { state: 'error', note: e.message });
        // Some layers have no timer of their own, or one of hours. The server keeps its own waiting time for each source.
        again = window.setTimeout(retry, 60000);
      }
    };
    const retry = () => { if (document.hidden) again = window.setTimeout(retry, 60000); else run(); };
    const timers: number[] = [];
    if (def.every) timers.push(window.setInterval(() => { if (!document.hidden) run(); }, def.every * 1000));
    if (def.tickMs && handle.tick) timers.push(window.setInterval(() => { if (!document.hidden) try { handle.tick!(Date.now()); } catch (e: any) { this.status(def.id, { state: 'error', note: String(e?.message ?? e) }); } }, def.tickMs));
    let due = 0;
    const later = () => { due ||= window.setTimeout(() => { due = 0; run(); }, 1000); };
    // Events missed while the stream was down are made good when it opens again.
    const ends = def.events?.length ? [...def.events, 'open'].map((e) => onLive(e, later)) : [];
    this.live.set(def.id, { def, handle, timers, run, deafen: () => { ends.forEach((end) => end()); clearTimeout(due); clearTimeout(again); } });
    run();
  }
  /** An image of a layer failed to load. */
  imageFailed(id: string) {
    if (this.live.has(id) && getState().status[id]?.state !== 'error') this.status(id, { state: 'partial', note: IMAGE_FAILED });
  }
  drop(id: string) {
    const l = this.live.get(id);
    if (!l) return;
    this.live.delete(id);
    l.timers.forEach(clearInterval);
    l.deafen();
    try { l.handle.remove(); } catch (e) { console.error('Layer ' + id + ' was not removed cleanly', e); }
    const { [id]: _, ...rest } = getState().status;
    setState({ status: rest });
  }
  sync(s: State, prev: State | null) {
    if (prev && s.settings.offline !== prev.settings.offline) this.review();
    const moved = !!prev && prev.station !== s.station;
    for (const def of LAYERS) {
      const want = !!s.layers[def.id];
      const have = this.live.get(def.id);
      if (want && !have) this.add(def);
      else if (!want && have) this.drop(def.id);
      else if (have && prev) {
        const base = def.id === 'night' && (s.base !== prev.base || s.wall !== prev.wall);
        if (moved || base || def.uses?.some((x) => s[x] !== prev[x]) || def.sections?.some((x) => s.settings[x] !== prev.settings[x])) have.run();
      }
      if (want && prev && s.opacity[def.id] !== prev.opacity[def.id] && this.map.getLayer(def.id)) this.map.setPaintProperty(def.id, 'raster-opacity', s.opacity[def.id]);
    }
  }
}
function planeIcon(): ImageData {
  const c = document.createElement('canvas');
  c.width = c.height = 40;
  const x = c.getContext('2d')!;
  x.fill(new Path2D('M20 3c2 0 3 3 3 6v6l14 9v4l-14-4v7l4 3v3l-7-2-7 2v-3l4-3v-7L3 28v-4l14-9V9c0-3 1-6 3-6z'));
  return x.getImageData(0, 0, 40, 40);
}
function popupBody(p: Record<string, any>): HTMLElement {
  // Feed text is untrusted, so it is only ever inserted as text.
  const el = document.createElement('div');
  const add = <K extends keyof HTMLElementTagNameMap>(tag: K, text: string) => { const n = document.createElement(tag); n.textContent = text; el.append(n); return n; };
  add('strong', String(p.t));
  for (const l of String(p.d ?? '').split('\n')) if (l) add('div', l);
  if (typeof p.u === 'string' && /^https?:/i.test(p.u)) { const a = add('a', 'More details'); a.href = p.u; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  if (p.mhz) {
    const t = { mhz: Number(p.mhz), mode: p.mode, info: p.info };
    const c = tuneCheck(t);
    if (c.show) {
      const b = add('button', c.label === 'Tune' ? 'Tune radio' : c.label);
      b.disabled = !c.ok;
      b.onclick = () => tuneRig(t.mhz, t.mode, t.info);
      if (c.reason) add('div', c.reason);
    }
  }
  return el;
}

export function MapView() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const map = new MlMap({ container: box.current!, style, center: [getState().station!.lon, 25], zoom: 1.6, attributionControl: { compact: false }, maxPitch: 0 });
    setMap(map);
    map.addControl(new NavigationControl({ showCompass: false }), 'bottom-right');
    map.addControl(new ScaleControl({ unit: 'imperial' }), 'bottom-right');
    const mgr = new Manager(map);
    let prev: State | null = null;
    let off = () => {};
    const apply = () => {
      const s = getState();
      const p = prev;
      if (s === p) return;
      prev = s;
      if (!p || s.base !== p.base || s.wall !== p.wall || s.net !== p.net || s.packs !== p.packs) {
        const base = effectiveBase(s);
        drawSaved(map, base === 'saved' ? s.packs : []);
        for (const l of ['base-land', 'base-coast', 'base-lakes']) map.setLayoutProperty(l, 'visibility', base === 'dark' || base === 'saved' ? 'visible' : 'none');
        for (const l of ['earth', 'streets']) map.setLayoutProperty('base-' + l, 'visibility', base === l ? 'visible' : 'none');
      }
      if (!p || s.globe !== p.globe || s.wall !== p.wall) map.setProjection({ type: s.globe && !s.wall ? 'globe' : 'mercator' });
      mgr.sync(s, p);
    };
    map.on('load', () => { map.addImage('plane', planeIcon(), { sdf: true }); apply(); off = subscribe(apply); });
    const back = () => { void mgr.recover(); };
    onBack.add(back);
    const review = window.setInterval(() => mgr.review(), 30000);
    map.on('moveend', () => { for (const l of mgr.live.values()) if (l.def.onMove) l.run(); });
    map.on('error', (e: any) => {
      if (e.sourceId && map.getSource(e.sourceId)?.type === 'raster') mgr.imageFailed(e.sourceId); else console.error(e.error);
    });
    const hits = (area: any) => { const layers = [...clickable].filter((l) => map.getLayer(l)); return layers.length ? map.queryRenderedFeatures(area, { layers }) : []; };
    map.on('click', (e) => {
      const { x, y } = e.point;
      const f = hits([[x - 4, y - 4], [x + 4, y + 4]])[0];
      if (f?.properties.t) new Popup({ maxWidth: '300px' }).setLngLat(e.lngLat).setDOMContent(popupBody(f.properties)).addTo(map);
    });
    map.on('mousemove', (e) => { map.getCanvas().style.cursor = hits(e.point).length ? 'pointer' : ''; });
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(box.current!);
    return () => { off(); onBack.delete(back); clearInterval(review); ro.disconnect(); for (const id of [...mgr.live.keys()]) mgr.drop(id); setMap(null); map.remove(); };
  }, []);
  return <div ref={box} className="map" />;
}
