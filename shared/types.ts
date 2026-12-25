export type Antenna = {
  id: string;
  name: string;
  /** wire: horizontal or sloping wire; vertical: ground-mounted or elevated vertical; collinear: VHF/UHF omni; yagi: directional */
  type: 'wire' | 'vertical' | 'collinear' | 'yagi';
  use: 'hf' | 'vhf';
  heightM: number;
  endHeightM?: number;
  /** Direction the wire runs, or a beam points, in degrees true. */
  azimuthDeg?: number;
  /** Free-space gain; for a VHF/UHF collinear, the 2 m figure. */
  gainDbi: number;
  gainDbi70cm?: number;
  /** Ground falling away along azimuthDeg lowers the takeoff angle that way. */
  groundSlopeDeg?: number;
  /** Feedline, tuner and transformer loss. */
  lossDb?: number;
};
export type Radio = { id: string; name: string; bands: string; powerW: number; control?: string };
export type Station = {
  callsign: string;
  lat: number;
  lon: number;
  place?: string;
  radios: Radio[];
  antennas: Antenna[];
  notify: { satellites: string[]; minElevation: number; leadMinutes: number };
  integrations: {
    rigctld: { enabled: boolean; host: string; port: number; allowTune: boolean };
    /** otherComputers: also listen to WSJT-X elsewhere on the network. It needs a multicast group. */
    wsjtx: { enabled: boolean; port: number; multicast?: string; otherComputers?: boolean };
    meshcore: { enabled: boolean; transport: 'serial' | 'tcp'; path?: string; host?: string; port?: number };
  };
  /** Values of every settings section by section id; see shared/sections.ts. */
  settings: Record<string, Record<string, unknown>>;
};
/** The station itself, without the settings of alerts and features. */
export type StationBasics = Omit<Station, 'settings'>;
/** Regular lat/lon grid, row-major from south to north and west to east. null means no data. */
export type Grid = { lat0: number; lon0: number; dLat: number; dLon: number; rows: number; cols: number; values: (number | null)[] };
