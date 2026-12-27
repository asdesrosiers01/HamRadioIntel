import type { Section, SettingsOf } from '../sections.ts';

const HOST = '[A-Za-z0-9][A-Za-z0-9.:-]*';
export const section = {
  id: 'aprs', title: 'APRS', group: 'links',
  note: 'The Internet link sends your callsign and rounded location to a public server as plain text. Nothing is ever transmitted by radio.',
  fields: [
    { key: 'isOn', type: 'bool', default: false, connects: true, label: 'Listen on the Internet (APRS-IS)' },
    { key: 'server', type: 'text', default: 'rotate.aprs2.net', max: 100, pattern: HOST, label: 'Internet server', help: 'By region: noam, soam, euro, asia or aunz, each followed by .aprs2.net. rotate.aprs2.net picks any.' },
    { key: 'isPort', type: 'num', default: 14580, min: 1, max: 65535, label: 'Internet server port' },
    { key: 'ssid', type: 'text', default: '', max: 2, pattern: '[A-Z0-9]{0,2}', label: 'SSID', help: 'Use a different SSID from any other APRS program you run. Digits or capital letters, not 0.' },
    { key: 'radiusKm', type: 'num', default: 150, min: 10, max: 500, unit: 'km', label: 'Distance around you' },
    { key: 'kissOn', type: 'bool', default: false, connects: true, label: 'Listen to a local receiver (KISS over TCP)' },
    { key: 'kissHost', type: 'text', default: '127.0.0.1', max: 100, pattern: HOST, label: 'Receiver address', help: 'The computer that runs Dire Wolf or another TNC program. In Dire Wolf leave KISSCOPY off.' },
    { key: 'kissPort', type: 'num', default: 8001, min: 1, max: 65535, label: 'Receiver port' },
    { key: 'heardMinutes', type: 'num', default: 60, min: 5, max: 1440, unit: 'minutes', label: 'Show "heard by your receiver" for' },
    { key: 'fadeMinutes', type: 'num', default: 80, min: 10, max: 1440, unit: 'minutes', label: 'Fade a station after' },
    { key: 'dropHours', type: 'num', default: 3, min: 1, max: 24, unit: 'hours', label: 'Remove a station after' },
    { key: 'maxStations', type: 'num', default: 5000, min: 100, max: 20000, label: 'Most stations to keep', help: 'The newest are kept. The same limit applies to objects.' },
    { key: 'showMessages', type: 'bool', default: false, label: 'Show messages between stations' },
  ],
} as const satisfies Section;
export type Settings = SettingsOf<typeof section>;
export const sections: readonly Section[] = [section];

/** Names of the two connections, as shown in the Radios tab. */
export const LINKS = { internet: 'APRS Internet', kiss: 'APRS receiver' } as const;

export type Weather = {
  windDeg: number | null; windMph: number | null; gustMph: number | null; tempC: number | null; humidity: number | null;
  pressureHpa: number | null; rain1hMm: number | null; rain24hMm: number | null; rainTodayMm: number | null;
};
/** relayed: another station passed it on inside its own packet, so this station itself was not heard. */
export type Heard = 'direct' | 'via' | 'relayed';
export type Kind = 'car' | 'house' | 'digipeater' | 'weather' | 'balloon' | 'other';
export type AprsStation = {
  call: string; lat: number | null; lon: number | null; positionAt: number | null; ambiguityKm: number; symbol: string; kind: Kind;
  comment: string; status: string; course: number | null; speedKt: number | null; altM: number | null; rangeKm: number | null; weather: Weather | null;
  /** When your receiver last heard it in the way that heard says, or null if not lately. */
  radioAt: number | null;
  internetAt: number | null;
  heard: Heard | null;
  /** In words, such as "probably via N0CALL-3". Empty when heard direct. */
  via: string;
  /** Who passed it to the Internet, in words. */
  gate: string;
  packets: number;
};
/** heard, via and radioAt are about the sender, never about the object. */
export type AprsObject = AprsStation & { from: string };
export type AprsMessage = { time: number; from: string; to: string; text: string };
export type AprsReply = { stations: AprsStation[]; objects: AprsObject[]; messages: AprsMessage[]; counts: { parsed: number; ignored: number }; /** Links that are on but not connected. */ down?: string[] };
