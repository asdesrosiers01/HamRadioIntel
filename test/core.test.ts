import assert from 'node:assert/strict';
import { test } from 'node:test';
import { altitudeDeg, bearingDeg, destination, distanceKm, fromGrid, nextSunEvent, subsolar, sublunar, toGrid } from '../shared/geo.ts';
import { beaconOn } from '../shared/bands.ts';
import { antennaGain, hop, hopMuf, predictPath, type Ionosphere } from '../shared/propagation.ts';
import type { Antenna } from '../shared/types.ts';
import { parseAdif } from '../server/adif.ts';
import { MeshFrames, meshFrame, parseMesh, parseWsjtx } from '../server/equipment.ts';
import { parseStation, validCall } from '../server/config.ts';
import { unescapeText, parseFleet, refractivity } from '../server/feeds/world.ts';
import { flareClass } from '../server/feeds/space.ts';
import { knifeEdge, mobileLoss } from '../server/coverage.ts';

const near = (a: number, b: number, tol: number, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what} expected ${b} +/- ${tol}, got ${a}`);
const W1AW = { lat: 41.7148, lon: -72.7272 };

test('Maidenhead locators round-trip', () => {
  assert.equal(toGrid(W1AW.lat, W1AW.lon), 'FN31pr');
  const c = fromGrid('FN31pr')!;
  near(c.lat, W1AW.lat, 0.03);
  near(c.lon, W1AW.lon, 0.05);
  assert.equal(fromGrid('ZZ99'), null);
});
test('great-circle distance and bearing', () => {
  const london = { lat: 51.5, lon: -0.12 };
  near(distanceKm(W1AW, london), 5450, 60);
  near(bearingDeg(W1AW, london), 52, 2);
  near(distanceKm(W1AW, destination(W1AW, 52, 1000)), 1000, 0.5);
});
test('sun position at a solstice, an equinox and mid February', () => {
  near(subsolar(Date.UTC(2024, 5, 20, 20, 51)).lat, 23.44, 0.02);
  near(subsolar(Date.UTC(2024, 2, 20, 3, 6)).lat, 0, 0.03);
  // The equation of time is about -14 minutes, or 3.55 degrees.
  near(subsolar(Date.UTC(2024, 1, 12, 12, 0)).lon, 3.55, 0.2);
});
test('moon position matches the total solar eclipse of 8 April 2024', () => {
  const t = Date.UTC(2024, 3, 8, 18, 17);
  near(distanceKm(subsolar(t), sublunar(t)) / 111.2, 0.35, 0.5, 'separation in degrees');
  near(sublunar(t).distanceKm, 359800, 2500);
  assert.ok(sublunar(t).illumination < 0.001);
  assert.equal(sublunar(t + 5 * 86400000).waxing, true);
  assert.equal(sublunar(t - 5 * 86400000).waxing, false);
});
test('next sunset is found', () => {
  const e = nextSunEvent(W1AW, Date.UTC(2024, 5, 20, 16))!;
  assert.equal(e.type, 'sunset');
  near(altitudeDeg(W1AW, subsolar(e.time)), -0.83, 0.3);
});
test('NCDXF beacon rotation', () => {
  assert.equal(beaconOn(0, Date.UTC(2024, 0, 1, 0, 0, 0)), 0);
  assert.equal(beaconOn(1, Date.UTC(2024, 0, 1, 0, 0, 10)), 0);
  assert.equal(beaconOn(0, Date.UTC(2024, 0, 1, 0, 3, 0)), 0);
  assert.equal(beaconOn(4, Date.UTC(2024, 0, 1, 0, 0, 0)), 14);
});

const iono = (ssn: number, time: number): Ionosphere => ({ time, ssn, kp: 1, soundings: [], drap: null });
const noon = Date.UTC(2024, 11, 24, 15);
const midnight = Date.UTC(2024, 11, 24, 4);
const eu = { lat: 50, lon: 8 };
const run = (mhz: number, t: number, ssn = 80) => predictPath({ tx: W1AW, rx: eu, mhz, powerW: 100, iono: iono(ssn, t) });
test('hop geometry', () => {
  near(hop(3000, 300).elev, 4.4, 1.5);
  assert.ok(hop(500, 300).elev > 45);
  near(hopMuf(8, 3, 1), 8, 0.05);
  near(hopMuf(8, 3, 3000), 24, 0.1);
});
test('propagation behaves like the real thing', () => {
  assert.ok(run(3.6, midnight).snr > run(3.6, noon).snr + 10, '80 m to Europe is a night band');
  assert.ok(run(21.1, noon).snr > run(21.1, midnight).snr + 15, '15 m to Europe is a day band');
  assert.ok(run(28.2, noon, 150).snr > run(28.2, noon, 10).snr + 5, '10 m needs sunspots');
  const flare = iono(80, noon);
  flare.drap = { lat0: -90, lon0: -180, dLat: 2, dLon: 4, rows: 91, cols: 90, values: new Array(91 * 90).fill(25) };
  assert.ok(predictPath({ tx: W1AW, rx: eu, mhz: 14.1, powerW: 100, iono: flare }).snr < run(14.1, noon).snr - 5, 'flares absorb');
});
test('antenna patterns follow height and slope', () => {
  const a: Antenna = { id: 'a', name: 'wire', type: 'wire', use: 'hf', heightM: 10, gainDbi: 2 };
  assert.ok(antennaGain(a, 7, 80, 0) > antennaGain(a, 7, 10, 0) + 5, 'a low 40 m wire fires upward');
  assert.ok(antennaGain({ ...a, heightM: 20 }, 14, 10, 0) > antennaGain(a, 14, 10, 0) + 2, 'height helps low angles');
  assert.ok(antennaGain({ ...a, azimuthDeg: 240, groundSlopeDeg: 8 }, 14, 8, 240) > antennaGain({ ...a, azimuthDeg: 240 }, 14, 8, 240), 'downhill ground helps that way');
});

test('ADIF import', () => {
  const r = parseAdif('Header <ADIF_VER:5>3.1.0 <EOH><CALL:5>K1ABC<QSO_DATE:8>20240102<TIME_ON:4>0304<BAND:3>20m<MODE:3>FT8<GRIDSQUARE:4>FN42<EOR> <call:4>W1XY<qso_date:8:d>20240103<time_on:6>010203<freq:6>14.074<lat:11>N042 30.000<lon:11>W071 15.000<eor><CALL:4>N0NE<EOR>');
  assert.equal(r.qsos.length, 2);
  assert.equal(r.skipped, 1);
  assert.equal(r.qsos[0].time, Date.UTC(2024, 0, 2, 3, 4));
  assert.equal(r.qsos[1].band, '20m');
  near(r.qsos[1].lon!, -71.25, 1e-6);
});
test('MeshCore frames survive splitting and noise', () => {
  const f = new MeshFrames();
  const packet = [0x88, 0xf4, 0xa0, 0x11, 0x02, 0xaa, 0xbb];
  const wire = Buffer.from([0x00, 0x3e, packet.length, 0, ...packet]);
  assert.equal(f.add(wire.subarray(0, 5)).length, 0);
  const [out] = f.add(wire.subarray(5));
  const m = parseMesh(out, 1)!.packet!;
  assert.deepEqual([m.snr, m.rssi, m.kind, m.route, m.hops], [-3, -96, 'Advert', 'Flood', 2]);
  assert.deepEqual([...meshFrame([4])], [0x3c, 1, 0, 4]);
});
test('MeshCore contact layout', () => {
  const b = Buffer.alloc(148);
  b[0] = 3;
  b[33] = 2;
  b.write('Hilltop', 100);
  b.writeUInt32LE(1700000000, 132);
  b.writeInt32LE(42500000, 136);
  b.writeInt32LE(-71500000, 140);
  const c = parseMesh(b)!.contact!;
  assert.deepEqual([c.name, c.type, c.lat, c.lon, c.time], ['Hilltop', 2, 42.5, -71.5, 1700000000000]);
});
test('WSJT-X decode datagram', () => {
  const u = (v: number) => { const n = Buffer.alloc(4); n.writeInt32BE(v); return n; };
  const s = (x: string) => Buffer.concat([u(x.length), Buffer.from(x)]);
  const b = Buffer.concat([Buffer.from('adbccbda', 'hex'), u(2), u(2), s('WSJT-X'), Buffer.from([1]), u(0), u(-12), Buffer.alloc(8), u(1500), s('~'), s('CQ K1ABC FN42')]);
  assert.deepEqual(parseWsjtx(b), { type: 'decode', isNew: true, snr: -12, df: 1500, mode: '~', message: 'CQ K1ABC FN42' });
  assert.equal(parseWsjtx(Buffer.from('nonsense....')), null);
});
test('callsigns are strict, because they reach query strings', () => {
  for (const c of ['K1ABC', 'W1AW', 'VE2JCW', '4X6TU', 'F5OYA/P', '3DA0RU']) assert.ok(validCall(c), c);
  for (const c of ["K1ABC' OR 1=1", 'K1;', '', 'HELLO']) assert.ok(!validCall(c), c);
  assert.throws(() => parseStation({ callsign: 'K1ABC', lat: 400, lon: 0 }), /Latitude/);
});
test('fleet parsing keeps the region and skips captions', () => {
  const r = parseFleet('<h2 class="x">In the Red Sea</h2><figure>USS Nimitz (CVN-68)</figure><p><a href="#">USS Gerald R. Ford</a> (CVN-78) is here.</p><h2>In the Philippine Sea</h2><p>USS Ronald Reagan (CVN-76)</p>');
  assert.deepEqual(r.map((g) => [g.hull, g.region]), [['CVN-78', 'In the Red Sea'], ['CVN-76', 'In the Philippine Sea']]);
});
test('radio physics helpers', () => {
  near(refractivity(15, 60, 1013), 319, 8);
  near(knifeEdge(0), 6, 0.2);
  assert.equal(knifeEdge(-1), 0);
  assert.equal(flareClass(1.24e-6), 'C1.2');
  assert.equal(flareClass(2.5e-3), 'X25.0');
});
test('headlines escaped twice are readable', () => {
  assert.equal(unescapeText('RNEI&#8217;s Q&amp;A &bogus; &#x41;'), 'RNEI’s Q&A &bogus; A');
});
test('VHF/UHF loss to a mobile agrees with the Hata suburban model', () => {
  const hata = (f: number, hb: number, km: number) => 69.55 + 26.16 * Math.log10(f) - 13.82 * Math.log10(hb) + (44.9 - 6.55 * Math.log10(hb)) * Math.log10(km) - 2 * Math.log10(f / 28) ** 2 - 5.4;
  for (const f of [150, 446, 915]) for (const hb of [50, 100, 200]) for (const km of [5, 10, 20]) near(mobileLoss(f, km, hb, 1.5, -5), hata(f, hb, km), 8);
});
