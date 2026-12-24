# HamRadioIntel

A live ham radio map for your own station: propagation, activity, satellites, weather and world events in one place. It runs on your computer, uses your radios and antennas in its predictions, and needs no accounts or API keys.

## Start

You need [Node.js](https://nodejs.org) 22.18 or newer.

```
git clone https://github.com/asdesrosiers01/HamRadioIntel.git
cd HamRadioIntel
npm install
npm run build
npm start
```

Open http://127.0.0.1:7373, choose **Station**, and enter your callsign, location, radios and antennas. They are saved in `config/station.local.json`, which git ignores.

## What it shows

Every item is a layer you can switch on or off.

| Group | Layers |
|---|---|
| On the air | Your station, who hears you, signals from your area, WSJT-X decodes, your logbook, DX spots, POTA, SOTA (partial), activity heat map, NCDXF beacons, repeaters, MeshCore nodes |
| Propagation | HF coverage from your station, MUF, ionosondes, aurora (OVATION), D-layer absorption, VHF/UHF terrain coverage, tropospheric ducting |
| Sky | Day and night, sun and moon with moonrise/moonset line, ISS, amateur satellites, Starlink |
| Weather and air | Radar, infrared clouds, hurricanes and tracks, US severe alerts, ocean buoys, air quality, carbon monoxide, methane, TEMPO nitrogen dioxide and formaldehyde |
| Awareness | Aircraft, carrier strike groups, disasters, earthquakes, submarine cables, shipping lanes, ocean air routes, strategic straits, population density |
| Reference | Maidenhead grid, CQ zones, ITU zones, borders |

The side panel has band conditions and a 24-hour outlook, spots, satellite passes with alerts, connected radios, headlines and station settings. **Wall map** is a full-screen world clock map in the style of a Geochron.

## Connect your equipment

Turn each link on under **Station**.

| Equipment | Setup |
|---|---|
| Most HF radios | Run Hamlib's `rigctld` for your model (`rigctl -l` lists them). The map follows your band. Click-to-tune is off until you allow it. |
| WSJT-X | Settings, Reporting, UDP server `127.0.0.1`, port `2237`. Decodes appear on the map and logged contacts are saved. |
| MeshCore | A companion radio by USB, or by TCP for Wi-Fi firmware. |
| Any logger | Import an ADIF file. |
| Handhelds and mobiles | Export nearby repeaters as a CHIRP CSV file. |

**The program never transmits.** The most it can do is set frequency and mode, inside the amateur bands, after you allow it. Keeping to your licence privileges is up to you.

These links are tested against simulated radios. Reports from real equipment are welcome.

## How far to trust it

**HF predictions are estimates.** The model combines live ionosondes, solar and geomagnetic data, and your antenna's height, slope and direction. It was tuned on half of one day of WSPR reports around one North American location, then checked against the other half:

| Band | Real paths it predicted | Skill (0 = chance, 1 = perfect) |
|---|---|---|
| 160m | 42% (only 33 paths) | 0.24 |
| 80m | 72% | 0.56 |
| 40m | 63% | 0.36 |
| 30m | 51% | 0.32 |
| 20m | 67% | 0.30 |
| 17m | 49% | 0.29 |
| 15m | 34% | 0.20 |

There were too few reports to score the other bands that day. In separate one-hour checks, 12m and 10m did no better than chance. **Conditions** shows a live score for your own area, and `node scripts/calibrate.ts` repeats the full test there.

Other limits:

- **VHF/UHF coverage** follows real terrain and a standard loss model, but has not been compared with measured signals.
- **Carrier strike groups** are placed at the middle of the sea named in a public weekly news report. They are not positions.
- **SOTA** is limited to summits mentioned in DX cluster spots, placed at the country. SOTA's API terms require approval for AI-generated software, so this program does not use that API.
- **Ocean air routes** are great circles between busy city pairs, not the day's filed tracks.
- **Aircraft** come from volunteer receivers and are sparse over oceans.
- **Methane** comes from NASA AIRS. TEMPO does not measure it.

Do not use this program for navigation or to protect life or property.

## Privacy and security

- The server answers only to this computer. `HRI_HOST` and `HRI_ALLOWED_HOSTS` can open it to your network, but there is no login, so use them only on a network you trust.
- Weather services receive your location rounded to about 10 km. Spotting services receive your callsign and grid square. Map tile servers see the area you are viewing.
- Your settings, logbook and cached data stay in `config/station.local.json` and `data/`.

## Data sources

Data is fetched when you use it and remains under each provider's terms. Some, including the submarine cable map, do not allow commercial use.

- **Radio:** PSK Reporter, WSPR.live, DX Summit, POTA, NCDXF/IARU, hearham.com, MeshCore map
- **Propagation and space:** NOAA SWPC, KC2G, GIRO, N0NBH, CelesTrak, SatNOGS
- **Weather and air:** RainViewer, NASA GIBS and EONET, NHC, National Weather Service, NOAA NDBC, Open-Meteo, Copernicus CAMS
- **Awareness:** adsb.lol, OpenSky, USNI News, GDACS, USGS, TeleGeography (CC BY-NC-SA), Shipping-Lanes dataset (CC BY 4.0)
- **Maps:** Natural Earth, OpenStreetMap, OpenFreeMap, AWS Terrain Tiles, HB9HIL zones (MIT)
- **Headlines:** ARRL, DX World, NG3K, SWLing Post, BBC, USNI News

## Development

`npm run dev` runs the server and a live-reloading page. `npm run check` runs the type check, tests and build.
