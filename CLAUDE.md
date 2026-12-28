# HamRadioIntel

A live ham radio map for the owner's own station. It runs on the owner's computer and needs no accounts. The GitHub repo is public (MIT), and so is this file.

`README.md` says what it does and how far to trust it. `docs/PLAN.md` holds the structure, the alert rules, the sources left out and why, and what is still unverified. Read both before a new piece of work.

## Commands
- `npm run check` runs the type check, the tests and a trial build. Run it before every commit.
- `npm run dev` for development. `npm run build`, then `npm start`, serves http://127.0.0.1:7373.
- Node 22.18 or newer. The server runs its TypeScript directly, with no build step.

## Structure
- One feature `<id>` lives in four places: `shared/features/<id>.ts` (settings), `server/features/<id>/index.ts`, `src/features/<id>/index.ts` (page), `docs/<id>.md`.
- `shared/` imports nothing from the server or the page. `server/core` and `server/notices` import no feature. Features reach each other only through `server/core/exchange.ts`, `shared/privileges.ts` or the Tune button. A test enforces this.

## Rules that do not bend
- No callsign, personal name, town, coordinates, email, LAN address or key in code, tests, docs or commit messages. Station data lives only in `config/station.local.json`, which git ignores.
- The program never transmits. It may send a radio four commands: read or set frequency, read or set mode. No KISS over a serial port, because opening a port can key some radio interfaces.
- "Could not check" is not "all clear". It never starts an alert and never ends one.
- Before adding a data source, read its terms and the "Sources left out" table. Several ban reuse or AI-written software.
- SondeHub stays off by default.
- Nothing here has been tested on a real radio, logger, TNC or APRS server. Don't write anything that implies it has.
