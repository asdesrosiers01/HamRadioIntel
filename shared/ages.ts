// How old a map layer may be before it misleads, and the words for an age.

/** Sources of which an old copy was used, each with the time it was fetched. 0 means that this is not known. */
export type StaleList = [feed: string, at: number][];
/** What the page last heard from one address. at: the last good reply. failed: the newest try gave none. */
export type Reply = { at: number | null; stale: StaleList; failed: boolean };
/** Every address with a reply, by routeKey(). */
export type Replies = ReadonlyMap<string, Reply>;

const HOUR = 3600000;
const DAY = 24;
/** The address without its query, so that moving the map does not add a new one each time. */
export function routeKey(path: string): string {
  const [route, query = ''] = path.split('?');
  const who = /(?:^|&)who=(\w+)/.exec(query)?.[1];
  return /^spots\/(psk|wspr)$/.test(route) && who ? route + '?who=' + who : route;
}
export function ageText(at: number, now: number): string {
  if (!at) return 'age unknown';
  const m = Math.round((now - at) / 60000);
  return m < 1 ? 'under 1 min' : m < 90 ? m + ' min' : m < 2880 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' days';
}
export const oldText = (at: number, now: number) => (at ? ageText(at, now) + ' old' : 'age unknown');
/** Local time, with the date when it was not today. */
export function asOf(at: number, now: number): string {
  if (!at) return 'an unknown time';
  const time = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return new Date(at).toDateString() === new Date(now).toDateString() ? time : new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + time;
}

type Rule = {
  /** The addresses the layer is drawn from. */
  routes: readonly string[];
  /** The sources that decide, when an address reads others that matter less. Otherwise all count. */
  feeds?: readonly string[];
  /** The layer is hidden when its data is older. Without it only the age is shown. */
  hours?: number;
};
const area = ['spots/psk?who=area', 'spots/wspr?who=area'];
const mine = ['spots/psk?who=mine', 'spots/wspr?who=mine'];
/** The limits are choices, not taken from a standard: about as long as the thing shown stays roughly true. */
export const LIMITS: Readonly<Record<string, Rule>> = {
  air: { routes: ['aircraft'], hours: 0.1 },
  dx: { routes: ['dx'], hours: 1 }, pota: { routes: ['pota'], hours: 1 }, sota: { routes: ['summits'], hours: 1 },
  area: { routes: area, hours: 1 }, heat: { routes: ['spots/heat'], hours: 1 }, mine: { routes: mine, hours: DAY },
  radar: { routes: ['radar'], hours: 1 }, cloudE: { routes: ['gibs'], hours: 1 }, cloudW: { routes: ['gibs'], hours: 1 }, cloudH: { routes: ['gibs'], hours: 1 },
  alerts: { routes: ['alerts'], hours: 1 }, lightning: { routes: ['hazards/lightning'], feeds: ['NOAA lightning times'], hours: 1 },
  drap: { routes: ['drap'], hours: 1 }, aurora: { routes: ['aurora'], hours: 1 },
  actcover: { routes: ['activation/grid'], feeds: ['NOAA 10.7 cm flux', 'KC2G / GIRO ionosondes'], hours: 6 }, sondes: { routes: ['soundings'], hours: 2 }, muf: { routes: ['geo/muf'], hours: 2 },
  prop: { routes: ['prop/grid'], feeds: ['NOAA 10.7 cm flux', 'KC2G / GIRO ionosondes'], hours: 6 },
  buoys: { routes: ['buoys'], hours: 6 }, aqi: { routes: ['air'], hours: 6 }, duct: { routes: ['ducting'], hours: 6 }, smoke: { routes: ['hazards/smoke'], hours: 6 },
  storms: { routes: ['eonet', 'nhc'], hours: DAY }, no2: { routes: ['gibs'], hours: DAY }, hcho: { routes: ['gibs'], hours: DAY },
  quakes: { routes: ['quakes'], hours: DAY }, hotspots: { routes: ['hazards/heat'], hours: DAY }, hms: { routes: ['hazards/hms'], hours: 2 * DAY },
  disasters: { routes: ['gdacs'], hours: 3 * DAY },
  iss: { routes: ['sats/stations'], hours: 7 * DAY }, starlink: { routes: ['sats/starlink'], hours: 7 * DAY }, amsat: { routes: ['sats/amateur'], hours: 14 * DAY },
  mesh: { routes: ['mesh'], hours: 30 * DAY }, csg: { routes: ['fleet'], hours: 30 * DAY },
  repeaters: { routes: ['repeaters'] }, cover: { routes: ['coverage'] }, cables: { routes: ['geo/cables', 'geo/landings'] }, lanes: { routes: ['geo/lanes'] },
  cq: { routes: ['geo/cq'] }, itu: { routes: ['geo/itu'] }, co: { routes: ['gibs'] }, ch4: { routes: ['gibs'] }, people: { routes: ['gibs'] },
};
/** Made on this computer, or already showing the age of each thing they draw. */
export const LOCAL: readonly string[] = ['station', 'decodes', 'log', 'beacons', 'night', 'sunmoon', 'airways', 'choke', 'grid', 'borders', 'aprs', 'balloons', 'needed', 'actparks'];
/** Pictures that the browser loads from the Internet itself. */
export const WEB: readonly string[] = ['radar', 'cloudE', 'cloudW', 'cloudH', 'no2', 'hcho', 'co', 'ch4', 'people', 'lightning', 'smoke'];

/** over: older than the layer may be, or of unknown age where there is a limit. partly: another source of it is fresh. */
export type LayerAge = { at: number; over: boolean; partly: boolean };
function ofRoute(rule: Rule, r: Reply, now: number): { at: number; over: boolean } | null {
  const counts = r.stale.filter(([feed]) => !rule.feeds || rule.feeds.includes(feed)).map(([, at]) => at);
  // With named sources one fresh one is enough, so the newest decides. Otherwise the oldest does.
  let at = !counts.length || (rule.feeds && counts.length < rule.feeds.length) ? null : rule.feeds ? Math.max(...counts) : Math.min(...counts);
  const past = (t: number) => rule.hours !== undefined && (!t || now - t > rule.hours * HOUR);
  // A page that could not ask, or did not for a long time, still shows what it had.
  if (r.failed || past(r.at!)) at = Math.min(at ?? Infinity, r.at!);
  return at === null ? null : { at, over: past(at) };
}
/** The age of a layer, or null when it is as new as its sources allow, or local, or not loaded. */
export function layerAge(id: string, replies: Replies, now: number): LayerAge | null {
  const rule = LIMITS[id];
  if (!rule) return null;
  const had = rule.routes.map((k) => replies.get(k)).filter((r) => r?.at) as Reply[];
  const old = had.map((r) => ofRoute(rule, r, now)).filter((x) => x !== null);
  if (!old.length) return null;
  const partly = old.length < had.length;
  return { at: Math.min(...old.map((x) => x.at)), over: !partly && old.every((x) => x.over), partly };
}
