// The spotter statement of the National Weather Service office for the station: finding it, and reading it.
import type { Settings } from '../../../shared/features/nets.ts';
import type { Outlook, Reading } from '../../../shared/nets.ts';
import { KINDS, type Rule, type Verdict } from '../../../shared/notices.ts';
import { fresh, parseJson } from '../../cache.ts';
import { isConfigured, section } from '../../config.ts';
import { place } from '../../feeds/nws.ts';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const TTL = 900;

// --- Zones ------------------------------------------------------------------------------------------
/** The zones in a line such as MDZ003>006-503-VAZ025-, without the expiry. */
export function expandZones(ugc: string): Set<string> {
  const out = new Set<string>();
  let prefix = '';
  for (const part of ugc.replace(/\s+/g, '').split('-')) {
    const m = /^([A-Z]{2}[CZ])?(\d{3}|ALL)(?:>(?:[A-Z]{2}[CZ])?(\d{3}))?$/.exec(part);
    if (!m) continue;
    prefix = m[1] ?? prefix;
    if (!prefix) continue;
    if (m[2] === 'ALL' || m[2] === '000') { out.add(prefix + 'ALL'); continue; }
    for (let n = Number(m[2]); n <= Number(m[3] ?? m[2]); n++) out.add(prefix + String(n).padStart(3, '0'));
  }
  return out;
}
/** Day, hour and minute in UTC, in the month that brings it nearest to the issue time. */
export function expiry(ddhhmm: string, issued: number): number | null {
  const [d, h, m] = [0, 2, 4].map((i) => Number(ddhhmm.slice(i, i + 2)));
  if (h > 24 || m > 59) return null;
  const at = new Date(issued);
  const all = [-1, 0, 1].map((k) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + k, d))).filter((x) => x.getUTCDate() === d).map((x) => x.getTime() + h * HOUR + m * 60000);
  return all.sort((a, b) => Math.abs(a - issued) - Math.abs(b - issued))[0] ?? null;
}
export type Segment = { zones: Set<string>; expires: number | null; text: string };
export function segments(product: string, issued: number): Segment[] {
  return product.replace(/\r\n?/g, '\n').split(/^[ \t]*\$\$/m).flatMap((text) => {
    // The codes can wrap over many lines, and end with the expiry.
    const m = /^([A-Z]{2}[CZ](?:\d{3}|ALL)[->][A-Z0-9>\-\s]{0,6000}?)(\d{6})-?[ \t]*$/m.exec(text);
    return m ? [{ zones: expandZones(m[1]), expires: expiry(m[2], issued), text: text.slice(m.index + m[0].length) }] : [];
  });
}

// --- The statement ----------------------------------------------------------------------------------
const TITLE = '(?:[A-Z]+ ){0,3}SPOTTERS?(?: [A-Z/&,]+){0,6} STATEMENT|(?:[A-Z]+ ){0,3}SPOTTER INFORMATION';
/** With its leading dot in any case. Without one only in capitals, so that a sentence is not taken for it. */
const DOTTED = new RegExp('^[ \\t]*\\.[ \\t]*(?:' + TITLE + ')[ \\t]*(?:\\.{2,}|:|$)(.*)$', 'im');
const BARE = new RegExp('^[ \\t]*(?:' + TITLE + ')[ \\t]*(?:\\.{2,}|:|$)(.*)$', 'm');
/** The text under the spotter heading, up to $$, && or the next heading. '' if there is none. */
export function spotterSection(product: string): string {
  const text = product.replace(/\r\n?/g, '\n');
  const m = DOTTED.exec(text) ?? BARE.exec(text);
  if (!m) return '';
  const lines = [m[1]];
  for (const l of text.slice(m.index + m[0].length).split('\n').slice(1)) {
    if (/^\s*(\$\$|&&)/.test(l) || /^\.[A-Z]{2}/.test(l) || /^\.\.\.[A-Z].*\.\.\.\s*$/.test(l)) break;
    if (!lines.at(-1)!.trim() && /^[A-Z][A-Z /,&-]{3,}\.{3}/.test(l)) break;
    // Marks for changed parts, not words of the forecaster.
    if (!/^\s*-- .*Changed .*--\s*$/.test(l)) lines.push(l);
  }
  return lines.map((l) => l.trimEnd()).join('\n').trim();
}
const ZONE_HOURS: Record<string, number> = { UTC: 0, GMT: 0, AST: -4, ADT: -3, EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7, AKST: -9, AKDT: -8, HST: -10, SST: -11, CHST: 10 };
/** Takes a line such as "Issued at 519 AM CST Sun Dec 27 2026" off the top. */
export function ownTime(text: string): { text: string; issued: number | null } {
  const m = /^\(?(?:Issued|Updated) at (\d{1,2}?):?(\d{2}) (AM|PM) ([A-Z]{3,4}) [A-Z]{3} ([A-Z]{3}) (\d{1,2}) (\d{4})\)?[ \t]*(?:\n|$)/i.exec(text);
  if (!m) return { text, issued: null };
  const zone = ZONE_HOURS[m[4].toUpperCase()];
  const day = Date.parse(m[5] + ' ' + m[6] + ' ' + m[7] + ' UTC');
  const at = day + ((Number(m[1]) % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0) - zone) * HOUR + Number(m[2]) * 60000;
  return Number.isFinite(at) ? { text: text.slice(m[0].length).trim(), issued: at } : { text, issued: null };
}

const re = (s: string) => new RegExp(s, 'i');
const NEED = 'needed|necessary|required|requested|activated';
/** Up to 60 characters of the same clause that do not make it a mere possibility. */
const SURE = '(?:(?!\\b(?:may|might|could|possibl[ey]|possibility)\\b)[^;]){0,60}?';
const ACTIVE = /\b(?:spotters?|skywarn|activat\w*)\b/i;
const NOT = "(?:\\b(?:not|never|no longer)|n['’]t)\\b";
const NEVER_NEEDED = re(NOT + '(?: \\w+){0,3}? (?:' + NEED + ')\\b');
const NEVER_EXPECTED = re(NOT + '(?: \\w+){0,3}? (?:expected|anticipated|likely|planned)\\b|\\bno (?:\\w+ ){0,3}?activation|\\bunlikely\\b');
const LIKELY = [
  re('\\b(?:spotters?|skywarn|assistance|activation)\\b' + SURE + '\\b(?:is|are|be) (?:\\w+ ){0,2}?(?:needed|necessary|required|activated)\\b'),
  re('\\bactivation\\b' + SURE + '\\b(?:requested|expected|anticipated|likely|probable)\\b'),
  /\b(?:requested|asked) to activate\b/i, /\brequest(?:s|ing)? (?:\w+ ){0,3}?activation\b/i,
];
const POSSIBLE = [
  /\b(?:may|might|could) (?:\w+ )?be (?:\w+ )?(?:needed|necessary|required|activated)\b/i, /\b(?:may|might|could) (?:need|be asked|be requested) to activate\b/i,
  /\bactivation\b[^;]{0,60}\b(?:possible|(?:may|might|could) be requested|ruled out)\b/i, /\b(?:possible|possibility of|chance of) (?:\w+ ){0,3}?activation\b/i,
];
/** "Report to net control when spotters are activated" says nothing about today. */
const CONDITION = /\b(?:if|when|whenever|whether|unless|until|once) (?:\w+ ){0,2}?(?:spotters?|skywarn|activation|activated|needed|requested)\b/i;

function readSentence(s: string): Reading {
  const about = ACTIVE.test(s);
  const reports = /\b(?:report\w*|measure\w*)\b/i.test(s);
  if ((NEVER_NEEDED.test(s) && (about || !reports)) || (about && NEVER_EXPECTED.test(s))) return 'not expected';
  if (!CONDITION.test(s)) {
    if (LIKELY.some((r) => r.test(s))) return 'likely';
    if ((about || !reports) && POSSIBLE.some((r) => r.test(s))) return 'possible';
  }
  if (reports && /\b(?:please|encouraged|asked|urged|request\w*|should|appreciated|welcome|need\w*)\b/i.test(s)) return 'reports wanted';
  return 'unclear';
}
/**
 * In one sentence "not" always wins. Between sentences a need wins, so that "Not needed today. May be needed
 * Monday." is not read as all clear.
 */
export function readStatement(text: string): Reading {
  const all = text.split(/\n\s*\n/).flatMap((p) => p.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/)).map(readSentence);
  return (['likely', 'possible', 'not expected', 'reports wanted'] as const).find((r) => all.includes(r)) ?? 'unclear';
}

// --- Fetching ---------------------------------------------------------------------------------------
type Product = { text: string; issued: number; stale: boolean; at: number };
/** The newest product of a type, or null if the office does not issue it. */
async function latest(type: 'HWO' | 'AFD', office: string): Promise<Product | null> {
  const base = 'https://api.weather.gov/products/types/' + type + '/locations';
  const isList = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0;
  // Asking for an office that is not on the list gives an error, not an empty answer.
  const list = await fresh(base, { feed: 'NWS ' + type + ' offices', ttl: TTL, check: (b) => { if (!isList(parseJson(b)?.locations)) throw new Error('The reply has no offices'); } });
  if (!Object.hasOwn(parseJson(list.body).locations, office)) return null;
  const r = await fresh(base + '/' + encodeURIComponent(office) + '/latest', { feed: 'NWS ' + type, ttl: TTL, check: (b) => { const v = parseJson(b); if (typeof v?.productText !== 'string' || !Number.isFinite(Date.parse(v.issuanceTime))) throw new Error('The reply has no text or time'); } });
  const v = parseJson(r.body);
  return { text: v.productText, issued: Date.parse(v.issuanceTime), stale: r.stale, at: r.at };
}

export type Found = Outlook & { /** When the text was last fetched. */ checkedAt: number | null };
export async function outlook(now = Date.now()): Promise<Found> {
  const blank: Found = { state: 'none', office: '', zone: '', product: null, issued: null, expires: null, reading: null, text: '', url: '', reason: '', checkedAt: null };
  if (!section<Settings>('nets').spotterOn) return { ...blank, state: 'off', reason: 'Turned off. Turn it on under Setup, Nets.' };
  // Until then the location is only an example.
  if (!isConfigured()) return { ...blank, state: 'off', reason: 'Enter your station under Setup first.' };
  let where = blank;
  try {
    const p = await place();
    if (!p.covered) return { ...blank, state: 'off', reason: 'Outside National Weather Service coverage' };
    const office = p.office.trim().toUpperCase();
    const zone = p.forecastZone;
    where = { ...blank, office, zone };
    if (!office || !zone) return { ...where, state: 'unavailable', reason: 'Your office or forecast zone is not known. Enter both under Setup, Severe weather. A forecast zone looks like MDZ008.' };
    const found = (product: 'HWO' | 'AFD', r: Product, text: string, issued: number, expires: number): Found => ({
      ...where, state: 'ok', product, issued, expires, text, reading: readStatement(text), checkedAt: r.at || null,
      url: 'https://forecast.weather.gov/product.php?site=' + encodeURIComponent(office) + '&issuedby=' + encodeURIComponent(office) + '&product=' + product + '&format=txt&version=1',
      reason: r.stale ? 'A newer statement could not be looked for.' : '',
    });
    const hwo = await latest('HWO', office);
    if (hwo) for (const s of segments(hwo.text, hwo.issued)) {
      if (!(s.zones.has(zone) || s.zones.has(zone.slice(0, 3) + 'ALL')) || s.expires === null || s.expires <= now) continue;
      const text = spotterSection(s.text);
      if (text) return found('HWO', hwo, text, hwo.issued, s.expires);
    }
    const afd = await latest('AFD', office);
    if (afd) {
      const own = ownTime(spotterSection(afd.text));
      const issued = own.issued ?? afd.issued;
      // This product names no end. Offices write a new one several times a day.
      if (own.text && issued + DAY > now) return found('AFD', afd, own.text, issued, issued + DAY);
    }
    // An old copy without a statement does not show that there is none now.
    if (hwo?.stale || afd?.stale) return { ...where, state: 'unavailable', reason: 'The National Weather Service could not be reached.' };
    return { ...where, reason: 'No spotter statement found for your office.' };
  } catch (e: any) {
    return { ...where, state: 'unavailable', reason: e?.message || String(e) };
  }
}

/** What the rule makes of an outlook. */
export function verdict(o: Found, now: number): Verdict {
  if (o.state === 'off') return { state: 'off', reason: o.reason };
  if (o.state === 'unavailable') return { state: 'unknown', reason: o.reason };
  if (o.state === 'none') return { state: 'ok', findings: [] };
  // reason is set when this is an old copy.
  if (o.reason && !(o.checkedAt && now - o.checkedAt < HOUR)) return { state: 'unknown', reason: o.reason };
  if (o.reading !== 'likely' && o.reading !== 'possible') return { state: 'ok', findings: [] };
  const d = new Date(o.issued!);
  const date = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  return { state: 'ok', findings: [{
    key: o.office + ' ' + o.reading + ' ' + date, rank: o.reading === 'likely' ? 2 : 1, level: 'notice',
    title: 'Spotters may be needed', body: o.text.length > 400 ? o.text.slice(0, 399) + '…' : o.text,
    why: 'The forecast office ' + o.office + ' names spotters for your ' + (o.product === 'HWO' ? 'zone' : 'area') + '. It does not show that a net is on the air.',
    source: 'National Weather Service', observedAt: o.issued!, expiresAt: o.expires!, url: o.url,
  }] };
}
export const spotterRule: Rule = {
  kind: 'spotter', name: KINDS.spotter.name, everySec: 900,
  on: () => section<Settings>('nets').spotterAlert,
  clearMinutes: () => 30,
  check: async (now) => verdict(await outlook(now), now),
};
