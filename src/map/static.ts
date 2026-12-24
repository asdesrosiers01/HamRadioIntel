// Hand-picked reference geography. Air routes are great circles between busy city pairs, not filed tracks.
export const AIRPORTS: Record<string, [number, number]> = {
  JFK: [40.64, -73.78], BOS: [42.36, -71.01], ORD: [41.98, -87.9], ATL: [33.64, -84.43], MIA: [25.79, -80.29], DFW: [32.9, -97.04], LAX: [33.94, -118.41], SFO: [37.62, -122.38], SEA: [47.45, -122.31], YYZ: [43.68, -79.63], ANC: [61.17, -150],
  LHR: [51.47, -0.45], CDG: [49.01, 2.55], FRA: [50.03, 8.57], AMS: [52.31, 4.76], MAD: [40.49, -3.57], LIS: [38.77, -9.13], KEF: [63.99, -22.6], IST: [41.26, 28.74], DXB: [25.25, 55.36], DOH: [25.27, 51.61],
  JNB: [-26.13, 28.24], LOS: [6.58, 3.32], NBO: [-1.32, 36.93], ADD: [8.98, 38.8], CAI: [30.11, 31.41], GRU: [-23.44, -46.47], EZE: [-34.82, -58.54], SCL: [-33.39, -70.79], BOG: [4.7, -74.15], PTY: [9.07, -79.38], MEX: [19.44, -99.07],
  HNL: [21.32, -157.92], NRT: [35.77, 140.39], ICN: [37.46, 126.44], PVG: [31.14, 121.81], HKG: [22.31, 113.92], TPE: [25.08, 121.23], SIN: [1.36, 103.99], BKK: [13.69, 100.75], DEL: [28.56, 77.1], BOM: [19.09, 72.87], SYD: [-33.95, 151.18], AKL: [-37.01, 174.79], PER: [-31.94, 115.97], GUM: [13.48, 144.8],
};
export const AIR_ROUTES: [string, string, string][] = [
  ...['JFK-LHR', 'BOS-LHR', 'JFK-CDG', 'ORD-FRA', 'YYZ-LHR', 'ATL-AMS', 'MIA-MAD', 'BOS-KEF', 'JFK-LIS', 'LAX-LHR', 'SEA-AMS'].map((r) => [...r.split('-'), 'North Atlantic'] as [string, string, string]),
  ...['LAX-NRT', 'SFO-HKG', 'SEA-ICN', 'ORD-PVG', 'LAX-SYD', 'SFO-SIN', 'HNL-NRT', 'LAX-HNL', 'LAX-AKL', 'ANC-ICN', 'SFO-TPE', 'HNL-GUM'].map((r) => [...r.split('-'), 'Pacific'] as [string, string, string]),
  ...['LIS-GRU', 'MAD-EZE', 'JFK-GRU', 'MIA-GRU', 'JNB-GRU', 'ATL-JNB', 'CDG-BOG', 'JFK-LOS'].map((r) => [...r.split('-'), 'South Atlantic'] as [string, string, string]),
  ...['DXB-SYD', 'DOH-PER', 'JNB-PER', 'DXB-SIN', 'NBO-BOM', 'JNB-SIN', 'SIN-SYD', 'BOM-SIN', 'DXB-JNB'].map((r) => [...r.split('-'), 'Indian Ocean'] as [string, string, string]),
  ...['SCL-SYD', 'SCL-AKL'].map((r) => [...r.split('-'), 'Southern Ocean'] as [string, string, string]),
];
export const CHOKEPOINTS: [string, number, number, string][] = [
  ['Strait of Hormuz', 26.57, 56.25, 'Persian Gulf oil and LNG exports'], ['Bab el-Mandeb', 12.58, 43.33, 'Red Sea southern entrance'], ['Suez Canal', 30.45, 32.35, 'Europe to Asia shortcut'],
  ['Strait of Malacca', 2.5, 101.4, 'Indian Ocean to Pacific trade'], ['Taiwan Strait', 24.5, 119.5, 'East Asian shipping'], ['Panama Canal', 9.08, -79.68, 'Atlantic to Pacific shortcut'],
  ['Strait of Gibraltar', 35.97, -5.5, 'Mediterranean entrance'], ['Turkish Straits', 41.1, 29.06, 'Black Sea entrance'], ['Danish Straits', 55.6, 11, 'Baltic entrance'],
  ['GIUK Gap', 63, -20, 'Greenland, Iceland, UK naval gap'], ['Bering Strait', 65.75, -168.9, 'Pacific to Arctic'], ['Cape of Good Hope', -34.8, 18.5, 'Alternative to Suez'], ['Luzon Strait', 20.5, 121.5, 'South China Sea to Pacific; many cables'], ['Cape Horn', -56, -67.3, 'Alternative to Panama'],
];
