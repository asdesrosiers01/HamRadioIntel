# Plan for version 0.2

## Order of work

1. **Foundation.** Shared parts and an empty place for each feature. Built.
2. **Nine features, side by side.** Each changes only its own files: aprs, balloons, hazards, nets, astro, dxneeded, logging, privileges, access. Built.
   Added later: planner, reach, emergency, offline, activation.
3. **Integration.** Done, in this order: privileges, access, logging, aprs, balloons, hazards, nets, astro, dxneeded.

## The foundation

- Settings by section. A section lists its fields once; the checks and the form under Setup come from that list.
- An alert engine with quiet hours, limits, mutes and no repeats, and rules for severe weather, solar flares, aurora and satellite passes.
- Links to radios that reconnect by themselves and show their state.
- A log that keeps contacts without a location, and merges the same contact from several programs.
- A cache that never replaces good data with bad.
- Tests that need no Internet.

**Password login is optional.** Without a password the server answers only to its own computer. See [Access](access.md).

## Where things go

| Part | Place |
|---|---|
| Settings of a feature | `shared/features/<id>.ts` |
| Server module: routes, links, alert rules | `server/features/<id>/index.ts` |
| Page module: map layers and panels | `src/features/<id>/index.ts` |
| Guide | `docs/<id>.md` |
| Data that ships with the program | `reference/` |

Rules that are easy to miss:

- A feature starts only after the owner has entered a station. Its routes answer before that.
- A feature restarts when a setting it names changes. Name single fields, such as `aprs.host`, if it holds a connection.
- A feature can have several settings sections, each with its own group under Setup.
- Panels get live events with `onLive` from `src/store.ts`, layers with `events`. All share one stream.
- `cached()` records each old copy it returns, and the reply names it in `X-HRI-Stale`. A new map layer needs a line in `shared/ages.ts`.
- Only `server/features/offline/packs.ts` may fetch map tiles, and only when the user presses a button.
- `exchange.aprsBalloons` says whether APRS could listen. An empty list alone does not mean "no balloons".

The contracts are described where they are defined: `shared/sections.ts`, `shared/notices.ts`, `server/core/`, `server/adif.ts`, `src/features/types.ts` and `test/helpers.ts`.

A test checks these rules:

- `shared/` imports nothing from the server or the page.
- No two features use the same layer id, alert kind, address or panel title.
- `server/core` and `server/notices` import no feature.
- A feature uses another only through `server/core/exchange.ts`, `shared/privileges.ts` or the Tune button.

## Alert rules

- "Could not check" is not "all clear". It never ends an alert and never starts one.
- The same event alerts once, and again only if it gets worse.
- Weather and lightning are never limited by number.
- During quiet hours only the chosen kinds come through. The rest wait for one summary.
- Rules run while a page is open, and for 10 minutes after.

## Sources left out

| Source | Reason |
|---|---|
| SOTA API | Its terms ban AI-generated software. |
| Blitzortung | Its terms ban use for storm warnings. |
| PowerOutage.us | Reported as personal use only. |
| ORNL ODIN power outages | Data had stopped, and its licence is unclear. |
| NIFC wildfires | No permission to reuse was found. EONET covers large fires. |
| NetLogger | Its terms do not cover showing its data elsewhere. |
| ARRL net directory and country list, Hurricane Watch Net, VoIP Hurricane Net | No permission to reuse. Links only. |
| Club Log, QRZ and LoTW over the network | They need accounts. Files you downloaded are read instead. |
| country-files.com | Its robots.txt blocks AI agents. An MIT-licensed copy of the file is used. |
| aprs.fi data, WSJT-X and Dire Wolf code | Terms or licences do not fit. |
| tile.openstreetmap.org, for saved areas | Its policy bans offline use and prefetching. OpenFreeMap allows it within limits. |
| JPL Horizons | It asks for contact details, and is not needed. |
| KISS over a USB serial port | Opening a port can key some radio interfaces. TCP only. |

SondeHub is built but off. Its operators object to apps written by AI, so ask them before you turn it on.

## Your choices

- Choose your licence class before you tune from the map.
- Import your log to get alerts for needed stations.
- Lightning alerts wait during quiet hours, unless you add them to the exceptions.
- New grids alert on 6 m and up. HF grids are only listed.
- Set a password before you open the program to other devices.

## When you upgrade

- The first save copies your old settings to a file ending in `.before-0.2`.
- Reload any page that was open.
- Import your ADIF file again to add states and confirmations.
- Tuning is refused until you choose a licence class.
- Opening the program to other computers needs a password.

## Still to do

- Run for several hours against simulated radios. Memory must level off.
- Look at the page on a real phone.
- Get a separate security review of login, tuning and every listener.

## Not verified

- No real radio, logger, TNC, APRS server, SondeHub feed or remote access has been tested.
- No full map area has been downloaded from OpenFreeMap, and the network was only lost in a test.
- The alert limits have not been compared with real days.
- The lightning image was transparent where there was no lightning in the images looked at. Whether its time marks the end of the 15 minutes is not known.
