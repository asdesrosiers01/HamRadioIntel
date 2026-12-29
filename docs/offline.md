# When the Internet is gone

The program runs on your computer, so the page still opens without the Internet. It shows the last data it fetched, with the age.

**Do not rely on it for safety.** Alerts for weather, flares and lightning need the Internet. Without it they say "could not be checked".

## What you see
- **A line above the map** says that the program is offline and when it last had contact. The program judges this from its own requests, so with few layers on it can take several minutes. A hotel login page counts as offline.
- **Ages** such as "3 h old" stand beside layers, headings and the numbers in the top bar. The time is when the program fetched the data. The measurement itself can be older.
- **Layers that are too old are hidden.** Turn that off under **Setup**, **Offline**. The age stays.
- "None as of 14:05" means that nothing was listed then. It says nothing about now.

If the program itself stops, the line says that the page lost contact with it.

## Get ready beforehand
Under **Setup**, **Ready for offline**:

- **Save area** stores a map with roads, water, places and summits. You choose the centre and a radius of 50 to 300 km, and can keep four areas.
- **Get data ready** fetches the sun and Kp, orbits, satellite frequencies, repeaters and VHF/UHF coverage. A tick means a current copy. An old copy never gets one.
- The [emergency view](emergency.md) has its own button for weather, repeaters and simplex range.

Choose **Saved areas** as the base map, or leave **Streets** or **Earth from space** chosen: without the Internet the saved areas take their place, and the picture returns with the network.

| Radius | Detail to expect |
|---|---|
| 50 km | Streets |
| 100 km | Main roads, sometimes streets |
| 200 to 300 km | Main roads, less in dense regions |

Each save stops at 45 MB, so an area round a large city shows less. The program says so when that happens. Saved areas are not updated by themselves; press **Update**.

## When a layer is hidden
These limits are choices, not a standard.

| Layer | Hidden after |
|---|---|
| Aircraft | 6 minutes |
| DX, park and summit spots, signals from your area, activity heat map | 1 hour |
| Radar, clouds, lightning, severe weather alerts, D-layer absorption, aurora | 1 hour |
| Ionosondes, MUF contours | 2 hours |
| HF coverage, buoys, air quality, ducting, forecast smoke | 6 hours |
| My signals, storms, earthquakes, satellite heat spots, nitrogen dioxide, formaldehyde | 1 day |
| Smoke seen by satellite | 2 days |
| Disasters | 3 days |
| Space station, Starlink | 7 days |
| Amateur satellites | 14 days |
| MeshCore nodes, carrier groups | 30 days |

Repeaters, VHF/UHF coverage, cables, shipping lanes, zones and other slow data show their age but stay. Data of unknown age is treated as too old. APRS, balloons and needed stations show an age for each station.

HF predictions leave out a flare fetched more than 1 hour ago and a Kp fetched more than 6 hours ago, and assume a quiet field instead.

## What does not work offline
- Alerts for weather, flares and lightning.
- Earth from space, Streets, radar, clouds and the other satellite pictures. The dark map is part of the program.
- After a restart without the Internet: aircraft, park, DX and WSPR spots. They are not kept on disk.

When the Internet returns, the program asks again at once where only the network had failed. A source that had asked for a pause gets it.

## Privacy
- Nothing extra is sent to find out whether the Internet is there.
- Saving an area shows OpenFreeMap, and Cloudflare which delivers for it, your network address and that area. Its centre is rounded to 0.1 degree, about 10 km. Your callsign is not sent.
- Anyone who can open the program can see the names and places of saved areas. They are kept in `data/offline/`.

## Map data and terms
Saved maps come from [OpenFreeMap](https://openfreemap.org), © [OpenMapTiles](https://www.openmaptiles.org/), data from [OpenStreetMap](https://www.openstreetmap.org/copyright). Its [terms](https://openfreemap.org/tos/) allow offline downloads that a user starts, each with at most 3,000 tiles and 50 MB. The program stays below that and downloads only when you press the button. The Streets map is never saved, because OpenStreetMap's tile servers do not allow it.

## Not tested yet
- A full download from OpenFreeMap. The tests use a stand-in for it. The map style was checked in a browser on about 13 live tiles around one coastal city.
- A real loss of the network. It was imitated in a test browser.
