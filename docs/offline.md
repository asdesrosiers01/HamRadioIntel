# When the Internet is gone

The program runs on your computer, so the page still opens without the Internet. It shows the last data it fetched, with the age.

**Do not rely on it for safety.** Alerts for weather, flares and lightning need the Internet. Without it they say "could not be checked".

## What you see
- **A line above the map** says that the program is offline and when it last had contact. It appears when three different sources fail within ten minutes, so it can come late, above all when little is switched on. A hotel login page counts as offline.
- **Ages** such as "3 h old" stand beside layers, headings and the numbers in the top bar. The time is when the program fetched the data. The measurement itself can be older.
- **Layers that are too old are hidden.** Turn that off under **Setup**, **Offline**. The age stays.
- "None as of 14:05" means that nothing was listed then. It says nothing about now.

If the program itself stops, the line says that the page lost contact with it.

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
- Earth from space, Streets, radar, clouds and the other satellite pictures. The dark map is part of the program.
- After a restart without the Internet: aircraft, park, DX and WSPR spots. They are not kept on disk.

When the Internet returns, the program asks again at once where only the network had failed. A source that had asked for a pause gets it.

## Privacy
Nothing extra is sent to find out whether the Internet is there.
