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

Open http://127.0.0.1:7373, choose **Setup**, and enter your callsign, location, radios and antennas. They are saved in `config/station.local.json`, which git ignores.

## What it shows

Every item is a layer you can switch on or off.

| Group | Layers |
|---|---|
| On the air | Your station, who hears you, signals from your area, WSJT-X decodes, your logbook, DX spots, needed stations, POTA, parks near you, SOTA (partial), activity heat map, NCDXF beacons, repeaters, APRS, MeshCore nodes |
| Propagation | HF coverage from your station or a planned park, MUF, ionosondes, aurora (OVATION), D-layer absorption, VHF/UHF terrain coverage, tropospheric ducting |
| Sky | Day and night, sun and moon with moonrise/moonset line, ISS, amateur satellites, Starlink, balloons |
| Weather and air | Radar, lightning, infrared clouds, forecast smoke, smoke seen by satellite, satellite heat spots, hurricanes and tracks, US severe alerts, ocean buoys, air quality, carbon monoxide, methane, TEMPO nitrogen dioxide and formaldehyde |
| Awareness | Aircraft, carrier strike groups, disasters, earthquakes, submarine cables, shipping lanes, ocean air routes, strategic straits, population density |
| Reference | Maidenhead grid, CQ zones, ITU zones, borders |

The side panel has seven tabs:

| Tab | Shows |
|---|---|
| Now | Active alerts, hazards near you, nets on now, stations worth working, and headlines |
| Conditions | Band conditions, a 24-hour outlook, and a planner for one place |
| Spots | Who is on the air, which stations you need, and a planner for park activations |
| Sky | Satellite passes, balloons, moonbounce and meteor showers |
| Nets | Your nets, the spotter outlook, and repeaters you can reach |
| Radios | Connected equipment and data sources |
| Setup | Your station and all settings |

**Wall map** is a full-screen world clock map in the style of a Geochron.

## Guides

| Guide | About |
|---|---|
| [Path planner](docs/planner.md) | The best band and hour for one place, and what another antenna would change |
| [Park activations](docs/activation.md) | The best bands, times and repeaters for a visit to a park, with a card to take along |
| [Needed DX](docs/dxneeded.md) | Stations on the air that would give you a new country, state or grid |
| [Tuning](docs/privileges.md) | Click-to-tune inside the segments of your US licence class |
| [Logging programs](docs/logging.md) | Contacts from WSJT-X, JTDX, N1MM Logger+ and N3FJP |
| [APRS](docs/aprs.md) | Stations from the Internet or your own receiver |
| [Balloons](docs/balloons.md) | Balloons near you, from APRS and, if you turn it on, SondeHub |
| [Lightning, smoke and fire](docs/hazards.md) | What the layers and the alert can and cannot tell you |
| [Nets](docs/nets.md) | Your net list, reminders and the spotter outlook |
| [Keyboard, screen reader and colour](docs/accessibility.md) | What was checked, and what does not work |
| [Emergency view](docs/emergency.md) | Weather, nets, repeaters, simplex range and a printable radio plan on one screen |
| [Offline](docs/offline.md) | Saved map areas, what still works without the Internet, and how old data is shown |
| [Repeater reach](docs/reach.md) | Which 2 m and 70 cm repeaters you can probably use |
| [Moon and meteors](docs/astro.md) | Moonbounce windows and meteor showers |
| [Password login](docs/access.md) | Needed before any other device can open the map |
| [Tailscale](docs/tailscale.md) | The map on your phone or another computer |
| [Container](docs/docker.md) | The map on a home server or NAS that is always on |

## Alerts

| Alert | Default |
|---|---|
| Severe weather (US only) | Severe or Extreme alerts for your location or zone |
| Solar flares | M5 or stronger while the sun is up at your station |
| Aurora | Kp 6, or a 20% chance overhead |
| Satellite passes | The satellites you choose under **Sky** |
| Lightning | Within 25 miles, and again within 10 miles. The data is 15 to 30 minutes behind |
| Balloons | Within 50 miles, once APRS or SondeHub is on |
| Needed DX | A new country or state, or a new grid on 6 m and up, on a band that seems open. Import your log first |
| Nets | 10 minutes before each of your nets |
| Spotter outlook (US only) | Off |

- Change or turn off each one under **Setup**. Turning all alerts off ends the active ones.
- Alerts are checked only while a page is open, and for 10 minutes after. An open page therefore keeps asking the services below for data, also in the background.
- During quiet hours, 22:00 to 07:00, only severe weather alerts come through. Lightning and nets wait too, unless you add them under **Setup**, **Alerts**. The rest come as one summary in the morning, if still true.
- If a source cannot be read, **Now** says so. That is not the same as "no alerts".
- For desktop notifications, press **Allow desktop notifications** under **Now**.

## Connect your equipment

Turn each link on under **Setup**.

| Equipment | Setup |
|---|---|
| Most HF radios | Run Hamlib's `rigctld` for your model (`rigctl -l` lists them). The map follows your band. Click-to-tune is off until you allow it and [choose your licence class](docs/privileges.md). |
| WSJT-X | Settings, Reporting, UDP server `127.0.0.1`, port `2237`. Decodes appear on the map and logged contacts are saved. JTDX works the same way. With a multicast group, WSJT-X on other computers is ignored until you allow it. |
| MeshCore | A companion radio by USB, or by TCP for Wi-Fi firmware. |
| N1MM Logger+, N3FJP | New contacts are added to your log here. See [Logging programs](docs/logging.md). |
| Any other logger | Import an ADIF file. |
| APRS receiver | Dire Wolf, or another program with KISS over TCP. Receive only. See [APRS](docs/aprs.md). |
| Handhelds and mobiles | Export nearby repeaters as a CHIRP CSV file. |

**The program never transmits.** The most it can do is set frequency and mode, after you allow it, inside the segments of the US licence class you choose. You are still responsible for where you transmit.

These links are tested only against simulated radios and programs. Reports from real equipment are welcome.

## How far to trust it

**HF predictions are estimates.** The model combines live ionosondes, solar and geomagnetic data, and your antenna's height, slope and direction. It was tuned on 13 days of WSPR reports from eight world regions, then scored once on 7 other days it had never seen (321,192 paths, no live ionosonde data):

| Band | Real paths it predicted | Skill before | Skill now (0 = chance, 1 = perfect) |
|---|---|---|---|
| 160m | 76% | 0.52 | 0.53 |
| 80m | 84% | 0.49 | 0.48 |
| 60m | 83% | 0.50 | 0.49 |
| 40m | 74% | 0.39 | 0.39 |
| 30m | 70% | 0.37 | 0.38 |
| 20m | 59% | 0.28 | 0.30 |
| 17m | 46% | 0.27 | 0.29 |
| 15m | 43% | 0.24 | 0.29 |
| 12m | 35% | 0.19 | 0.25 |
| 10m | 30% | 0.13 | 0.24 |

The average gain is small but real: 0.026, with a 95% range of 0.012 to 0.039. Most of it is on 15, 12 and 10 m. The model now misses more real openings there, but raises far fewer false alarms. Paths from Africa, East Asia and Oceania did not improve. 6 m scored worse, so it keeps the earlier model.

**The percentages are the chance that one home station, picked at random among those listening, copies you.** They were fitted to the same 13 tuning days, then checked on 5 other days: when the model gave about 44%, 43% of listening WSPR stations copied the signal, and when it gave about 64%, 62% did. Those 5 days had already helped choose the model, and none had live ionosonde data. Three limits:

- Few WSPR signals are strong enough for voice, so SSB chances could be checked only up to about 6%. Higher ones are extrapolated.
- 6 m had few reports. In the check it said 2.9% on average and 0.8% was heard.
- The Test column in **Conditions** labels each band Good, Fair or Weak from the table above. The label rates the forecast, not the band.

**Conditions** shows a live score for your own area, and `node scripts/calibrate.ts` repeats the full test there.

Other limits:

- **VHF/UHF coverage** follows real terrain and a standard loss model, but has not been compared with measured signals. The shadow of a building beside your antenna is a rough estimate.
- **Carrier strike groups** are placed at the middle of the sea named in a public weekly news report. They are not positions.
- **SOTA** is limited to summits mentioned in DX cluster spots, placed at the country. SOTA's API terms require approval for AI-generated software, so this program does not use that API.
- **Ocean air routes** are great circles between busy city pairs, not the day's filed tracks.
- **Aircraft** come from volunteer receivers and are sparse over oceans.
- **Methane** comes from NASA AIRS. TEMPO does not measure it.
- **Lightning, smoke and heat spots** are late or forecast, and can miss things. "Could not be checked" does not mean "none".
- **Balloons** depend on volunteer receivers. The SondeHub reader has never been tried on the real service.
- **Needed DX** uses a country list from January 2025, so newer callsigns can be missing or wrong.
- **Simplex range** in the emergency view is a terrain estimate, never compared with measured signals.
- **Nets** are shown by your schedule. The program cannot know whether a net is on the air.
- **Moon and meteor** results have not been compared with contacts on the air.

Do not use this program for navigation or to protect life or property.

## Privacy and security

- Without a password, the server answers only to a browser on the same computer, and not to pages of other websites. To open it to other devices, first run `npm run set-password`, then follow the [Tailscale guide](docs/tailscale.md), which is untested, or the [container guide](docs/docker.md). Never open the program to the Internet. The login has had no independent security review.
- Your settings, logbook, nets, radio plan, alerts, login data and cached data stay in `config/station.local.json` and `data/`. No callsign from your log is sent anywhere.

What other services receive, besides your network address:

| Service | Receives |
|---|---|
| Weather services, and NOAA for the lightning alert | Your location rounded to about 10 km. The National Weather Service uses it to find your forecast zone and office. The emergency view also sends your zones. Rounding can pick a neighbouring zone; correct it under **Setup**, **Severe weather**. |
| Spotting services | Your callsign and grid square |
| WSPR.live, for the path planner if you turn on its reports | The areas around your 4-character grid square and around the place you choose |
| OpenFreeMap, only when you press **Save area** | The area you save, with its centre rounded to 0.1 degree |
| Map, lightning and smoke image servers | The area you are viewing, straight from your browser, and the address of this page. Over Tailscale that is the full name of the computer and your tailnet |
| AWS Terrain Tiles, for VHF/UHF coverage and simplex range | The map squares around your station, each roughly 60 km wide |
| AWS Terrain Tiles, for repeater reach and the emergency view | A fixed block of squares around yours, each roughly 15 km wide |
| AWS Terrain Tiles, when you press **Check repeaters** for a park | The same kind of block around the place you plan for |
| adsb.lol and OpenSky, for aircraft | The middle of the map you are viewing, rounded to 1 degree |
| Open-Meteo, for air quality | Points around the middle of the map you are viewing |
| APRS-IS, only if you turn it on | Your callsign, your location rounded to 0.1 degree, and a distance, as plain text |
| SondeHub, only if you turn it on | Your location rounded to 0.1 degree, a distance, the balloons you follow, and a random name for this program |

SondeHub's operators have complained about apps written with AI, like this one. [Ask them](docs/balloons.md) before you turn it on.

## Data sources

Data is fetched when you use it and remains under each provider's terms. Some, including the submarine cable map, do not allow commercial use.

- **Radio:** PSK Reporter, WSPR.live, DX Summit, POTA, NCDXF/IARU, hearham.com, MeshCore map, APRS-IS volunteers. APRS is a registered trademark of TAPR
- **Propagation and space:** NOAA SWPC, KC2G, GIRO, N0NBH, CelesTrak, SatNOGS
- **Countries and states:** `cty.dat` by Jim Reisert AD1C ([MIT](reference/cty.LICENSE.txt)), country numbers from the ADIF specification 3.1.8, Natural Earth
- **Balloons:** [SondeHub](https://sondehub.org) ([CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)), off by default
- **Meteor showers:** ten rows of Table 5, 2027 Meteor Shower Calendar. [Source: International Meteor Organization (IMO) - www.imo.net](https://www.imo.net). See its [terms](https://www.imo.net/about/using-imo-data/)
- **Weather and air:** RainViewer, NASA GIBS and EONET, NHC, National Weather Service, NOAA NDBC, Open-Meteo, Copernicus CAMS
- **Lightning, smoke and fire:** NOAA nowCOAST / NWS Ocean Prediction Center, National Weather Service, NOAA/NESDIS HMS. We acknowledge the use of data from NASA's Fire Information for Resource Management System ([FIRMS](https://www.earthdata.nasa.gov/data/tools/firms))
- **Licence segments:** 47 CFR Part 97, October 2025, and the 60 m rule in force from 13 February 2026
- **Awareness:** adsb.lol, OpenSky, USNI News, GDACS, USGS, TeleGeography (CC BY-NC-SA), Shipping-Lanes dataset (CC BY 4.0)
- **Maps:** Natural Earth, OpenStreetMap, OpenFreeMap, AWS Terrain Tiles, HB9HIL zones (MIT)
- **Headlines:** ARRL, DX World, NG3K, SWLing Post, BBC, USNI News

The National Weather Service and the other services do not endorse this program. SKYWARN is a registered mark of the National Weather Service.

## Upgrade from 0.1

After `git pull`, run `npm install` and `npm run build`, start the program again, and reload any open page.

- **Tuning** is refused until you choose your licence class under **Setup**, **Tuning**.
- **Other computers** can open the program only after you set a password. `HRI_HOST` and `HRI_ALLOWED_HOSTS` alone are no longer enough.
- **Import your ADIF file again.** This adds states and confirmations, which needed DX uses.
- Your old settings are copied to a file ending in `.before-0.2` at the first save, and your old log to `data/log.json.before-0.2`.

## Development

`npm run dev` runs the server and a live-reloading page. `npm run check` runs the type check and tests, and builds into `data/check/dist` without touching the page in use. Tests need no Internet.

## Licence

[MIT](LICENSE). Data keeps the terms of its provider.
