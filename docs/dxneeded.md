# Needed DX

Stations on the air now that would give you a new country, US state or grid, and whether the band is open for you.

**Import your ADIF file again to add states and confirmations.** Logs imported before version 0.2 do not have them. With an empty log there is no list and no alert.

## Where to look

- **Spots**, **Needed**: every needed station, with the reason. Filter by country, state, grid or **Open now**.
- **Now**, **Worth working now**: the first five that are open.
- The **Needed stations** layer on the map.
- **Setup**, **Needed DX**: what alerts, and the limits.

## How it decides

**Stations** come from DX Summit, Parks on the Air, PSK Reporter reports that begin or end near you, and WSJT-X on this computer. WSPR signals are never needed stations.

**Country.** Worked out from the callsign on this computer. No callsign from your log or the spots is sent anywhere. Calls with /MM or /AM belong to no country, and an unclear call gets none. If another source names another country, or the station's grid is in the United States and its callsign is not, or the other way round, the station is marked uncertain and does not alert. Canada and Mexico share grids with the United States, so there a grid tells nothing.

**State.**

| Shown as | Based on | Alerts |
|---|---|---|
| New state | A park in one state | Yes |
| New state | A grid that touches one state only, or a finer grid with no other state within about 10 km | Yes |
| State to confirm | The state you logged for that call before | No |
| Possible new state | A grid or park shared by several states. All are named | No |

- The number in a callsign is never used. The District of Columbia counts as Maryland.
- For portable calls a grid gives only a possible state or grid.
- Grids from PSK Reporter may be the home location.
- A contact in your log without a state counts as worked for the state of its grid, if the grid lies in one state. It never counts as confirmed.

**Needed** means never worked. You can change that to never confirmed: LoTW, card and credit count; eQSL and QRZ are shown but do not count. A DXCC credit confirms only the country.

**Open** is one of these:

1. **Heard here**: WSJT-X on this computer decoded the station on that band in the last 15 minutes.
2. **Heard nearby**: a station within 150 km of you and one within 1000 km of the target heard each other, one way or both, on that band in the last 30 minutes. The report must span at least half the distance to the target.
3. **Predicted**: the model gives at least a 20% chance that an average station there would copy you. This counts only on 80, 40, 30, 20 and 17 m, because the model has weak or no skill on the other bands.

**Alerts** need a sure country, state or grid, an open band and a spot from the last 15 minutes. HF grids are listed but do not alert. The same need on the same band stays silent for 12 hours. One station gives one alert, for the best thing it offers. If you have chosen a licence class, stations outside your segment are listed but do not alert. A spot that does not name its mode counts as outside only if no mode would fit.

If DX Summit, Parks on the Air or PSK Reporter cannot be read and nothing needed is found, the page and **Now** say so. That is not the same as "nothing needed".

## Limits

- The country list is from January 2025. Newer special callsigns may be missing or wrong.
- Many DX spots give no position. The middle of the country is then used, which is poor for large countries.
- A spot can be wrong, and a station can be gone by the time you listen.
- State borders are simplified, so a grid at a border counts for both states.
- Heard nearby means digital modes and WSPR. Voice needs a stronger signal.

## Credits

- Countries: `cty.dat` by Jim Reisert AD1C, MIT licence. See `reference/cty.LICENSE.txt`. The copy is the one in the WSJT-X repository.
- Country numbers: the ADIF specification 3.1.8.
- States: Natural Earth, public domain.
- Spots: DX Summit, Parks on the Air, PSK Reporter, WSPR.live.

`node scripts/build-reference.ts <folder>` makes the files in `reference/` again. The program itself never downloads them.
