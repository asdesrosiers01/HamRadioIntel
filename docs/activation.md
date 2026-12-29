# Planning a park activation

**Spots** tab, **Plan a park activation**. Choose a park or enter a position, then a start, a length, a mode, your power and a portable antenna. You get the best band for each hour, sunrise and sunset, a warning if 00:00 UTC falls in your visit, and the repeaters you can probably use there. You can save a text card and a CHIRP file to take along.

## The park list
The program never downloads the list. Open <https://pota.app/all_parks_ext.csv> in your browser, save it, and choose the file in the panel. You can plan by position without it.

No terms were found that allow or forbid programs to fetch this file. So do not open this feature to the public on a shared server unless Parks on the Air agrees, because the server would then republish its list. The program is not affiliated with or endorsed by POTA.

## What the figures mean
Each figure is the chance that one home station, picked at random at that distance, copies you. Near is 150 to 300 km, mid 600 to 1000 km, far 1500 to 2500 km, each in eight directions. Many stations look for parks, so low figures can still bring contacts. The band with the highest average is named, if it reaches 3% at any distance.

60 m is shown but never recommended, because its channels and power limits differ by country. **Bands are not checked against your licence.**

## How far to trust it
- The HF model is the one behind **Conditions**. Its score is in the README. It was not scored for portable stations.
- The portable antennas are assumptions: an end-fed wire from 8 m down to 2 m, a flat dipole at 8 m, and a loaded whip with radials.
- Ground wave and sporadic E are left out. Points over the sea count like points over land.
- A flare counts for one hour ahead. More than 24 hours ahead a quiet magnetic field is assumed.
- Repeaters use the method of [Repeater reach](reach.md), for a 5 W handheld or a 50 W mobile, 1.5 m up among trees. It has not been compared with contacts on the air.
- The CHIRP file has not been opened in CHIRP. If the list gives no plain tone, the comment says **Check tone**.
- A pin is one point. The program does not know park boundaries, opening hours or closures.

## Rules it reminds you of
Read on 24 December 2026 at [docs.pota.app](https://docs.pota.app/docs/rules.html). Check them before you go.
- 10 contacts from the park within one UTC day.
- Contacts through repeaters do not count, unless the repeater is on a satellite.
- You and all your equipment must be inside the park and on public property.
- The Late and Early Shift times come from the longitude of the park. For a park in several states or provinces POTA uses the pin of that state or province, so the times shown can be off.

## Privacy
Your home is never in the card or the CHIRP file, nor any distance or bearing from it. The card does show where and when you will be. Planning sends nothing to POTA or hearham.com beyond the lists the map already reads. **Check repeaters** asks the terrain server (AWS) for a fixed block of squares around the one you plan for, about 15 km wide.
