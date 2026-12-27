# Balloons

Weather balloons (radiosondes) and amateur balloons on the map, in a list under **Sky**, and as an alert when one is within 50 miles. Change the limits under **Setup**, **Balloons**.

## Sources

| Source | Default | Shows |
|---|---|---|
| APRS | Used when [APRS](aprs.md) is on | Amateur balloons that send APRS. "May be a balloon" means the program is not sure; those alert only if you ask for it. |
| SondeHub | Off | Radiosondes and amateur balloons heard by volunteers, with predicted landings |

### Before you turn on SondeHub

- **Ask first.** Its operators have complained about apps written with AI, like this one. No term forbids this use, but please ask support@sondehub.org.
- **It has never been tried on the real service.** It was written from the documents and tested with made-up data, so it may not work.

If SondeHub refuses the connection, the program stops and does not try again until you change the setting or restart the program.

## What is sent

APRS balloons cause no extra request. With SondeHub on, SondeHub receives:

- your location rounded to 0.1 degree (about 10 km) and the distance you chose, at most once in 30 minutes
- the names of the balloons you follow, at most 50
- your Internet address, and a random name for this program that starts with HamRadioIntel

Your exact location stays on your computer. Distances are worked out there. Nothing is ever reported to SondeHub. The address it gives us for the live feed is kept in `data/balloons.json`.

## Alerts

- One alert for each balloon with a position under 10 minutes old. It can alert again if the balloon was away for more than an hour.
- **Predicted landing** alerts are off by default. A prediction can be wrong by many miles.
- If a source that is on cannot be read, **Now** says so. That is not the same as "no balloons".

## Limits

- Coverage depends on volunteer receivers. An empty list does not mean an empty sky.
- SondeHub announces a balloon when it is new. One that starts outside your distance and drifts in later can be missed.
- The list of balloons already in flight is asked for at the start and after a break of 20 minutes or more, at most once in 30 minutes. Until it comes, the page and **Now** say that balloons can be missing.
- A balloon leaves the list 60 minutes after it was last heard. Tracks are kept only while the program runs.
- "Landed" is worked out from height and speed, or taken from SondeHub. It can be wrong.
- Do not use this for aviation or safety. Ask before you enter private land to look for a balloon.

## Licence

SondeHub data: [SondeHub](https://sondehub.org), [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/). The MIT licence of this program covers its code, not that data. If you share the data, or something made from it, credit SondeHub and keep the same licence.
