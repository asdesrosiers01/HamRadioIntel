# Path planner

**Conditions**, **Path planner**. Choose a place, and it shows which band to use and at what hour, and what another antenna height, slope or direction would change.

## Use
1. Press **Turn on WSPR reports** the first time. Without them you get only the model's guesses.
2. Enter a grid square, a latitude and longitude, or a region, or pick the place on the map.
3. Choose the mode at the top of the tab, and your power.
4. Read the list of best hours, or the grid of the next 24 hours. Hold the pointer over a cell for its number.
5. Open **What if the antenna were different?** to change the height, direction or ground slope. Nothing is saved to your station.

## What the numbers mean
A percentage says in how many of 100 such hours a typical WSPR station there would hear you well enough for the mode. It is not the chance of a contact: somebody must also be listening. It never goes above 95.

It comes from the last 7 days of WSPR reports between your area and that place, both directions together, adjusted for your power, mode and antenna. A band needs reports on 3 or more days. Below that it shows only dots, where the HF model finds the hour possible.

## How far to trust it
- **On held-out hours** this method scored a skill of 0.64 to 0.79 (0 is chance, 1 is perfect). The model alone, in its earlier version, scored 0 to 0.28 on the same hours. The test covered 10 paths in two weeks. It asked whether any WSPR report came through, not whether a voice contact would work.
- **Where few people run WSPR it reads too low.** On paths to the Caribbean the skill was 0 to 0.19.
- **It assumes the coming day is like last week.** A storm warning is shown when one is in force or forecast and the path passes high latitudes.
- **The antenna part is a simple formula over even ground.** Use the differences, not the values. It ignores the height of verticals.
- It covers the short path only, and has not been compared with contacts on the air.

## What is sent
Nothing until you turn on WSPR reports and choose a place. Then one question goes to wspr.live with the areas around your 4-character grid square and that of the place. Your callsign and exact location are not sent. It is asked again at most every 3 hours while the page is open. It is off by default. Change it under **Setup**, **Path planner**.

WSPR data: wspr.live and wsprnet.org, free for research and own projects whose results are free of charge.
