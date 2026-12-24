export type Band = { id: string; mhz: number; lo: number; hi: number; wspr?: number; color: string };

export const HF_BANDS: Band[] = [
  { id: '160m', mhz: 1.84, lo: 1.8, hi: 2.0, wspr: 1, color: '#8c6bb1' },
  { id: '80m', mhz: 3.57, lo: 3.5, hi: 4.0, wspr: 3, color: '#6a7fdb' },
  { id: '60m', mhz: 5.36, lo: 5.06, hi: 5.45, wspr: 5, color: '#4aa3df' },
  { id: '40m', mhz: 7.07, lo: 7.0, hi: 7.3, wspr: 7, color: '#35bcd0' },
  { id: '30m', mhz: 10.14, lo: 10.1, hi: 10.15, wspr: 10, color: '#2fc4a0' },
  { id: '20m', mhz: 14.1, lo: 14.0, hi: 14.35, wspr: 14, color: '#63cf62' },
  { id: '17m', mhz: 18.1, lo: 18.068, hi: 18.168, wspr: 18, color: '#b5d13d' },
  { id: '15m', mhz: 21.1, lo: 21.0, hi: 21.45, wspr: 21, color: '#f0cf3c' },
  { id: '12m', mhz: 24.93, lo: 24.89, hi: 24.99, wspr: 24, color: '#f7a93b' },
  { id: '10m', mhz: 28.2, lo: 28.0, hi: 29.7, wspr: 28, color: '#f37d43' },
  { id: '6m', mhz: 50.3, lo: 50.0, hi: 54.0, wspr: 50, color: '#ea5a5a' },
];
export const VHF_BANDS: Band[] = [
  { id: '2m', mhz: 146, lo: 144, hi: 148, color: '#e36bb0' },
  { id: '1.25m', mhz: 223.5, lo: 222, hi: 225, color: '#d59be8' },
  { id: '70cm', mhz: 446, lo: 420, hi: 450, color: '#b8b8ff' },
  { id: '33cm', mhz: 915, lo: 902, hi: 928, color: '#cfd8dc' },
];
export const ALL_BANDS = [...HF_BANDS, ...VHF_BANDS];
export const bandOf = (mhz: number) => ALL_BANDS.find((b) => mhz >= b.lo && mhz <= b.hi);

/** SNR needed in a 2500 Hz reference bandwidth. */
export const MODES = { SSB: 10, CW: -8, FT8: -20, WSPR: -28 } as const;
export type Mode = keyof typeof MODES;

/** NCDXF/IARU beacons in transmit order: ten seconds each, three-minute cycle. */
export const BEACON_FREQS = [14.1, 18.11, 21.15, 24.93, 28.2];
export const BEACONS: [string, number, number, string][] = [
  ['4U1UN', 40.75, -73.97, 'United Nations NY'], ['VE8AT', 79.99, -85.95, 'Eureka, Nunavut'], ['W6WX', 37.16, -121.9, 'Mt Umunhum, CA'],
  ['KH6RS', 20.77, -156.35, 'Maui, HI'], ['ZL6B', -41.06, 175.58, 'Masterton, NZ'], ['VK6RBP', -32.11, 116.05, 'Rolystone, AU'],
  ['JA2IGY', 34.46, 136.78, 'Mt Asama, Japan'], ['RR9O', 54.98, 82.89, 'Novosibirsk'], ['VR2B', 22.27, 114.17, 'Hong Kong'],
  ['4S7B', 6.9, 79.87, 'Colombo'], ['ZS6DN', -25.9, 28.27, 'Pretoria'], ['5Z4B', -1.25, 36.88, 'Kariobangi, Kenya'],
  ['4X6TU', 32.06, 34.77, 'Tel Aviv'], ['OH2B', 60.29, 24.39, 'Karkkila, Finland'], ['CS3B', 32.82, -17.23, 'Madeira'],
  ['LU4AA', -34.62, -58.36, 'Buenos Aires'], ['OA4B', -12.08, -76.98, 'Lima'], ['YV5B', 9.1, -67.82, 'Caracas'],
];
export const beaconOn = (freqIndex: number, t: number) => (((Math.floor(t / 10000) - freqIndex) % 18) + 18) % 18;
