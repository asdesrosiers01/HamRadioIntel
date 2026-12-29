# Repeaters you can reach

**Nets** tab, **Repeaters you can reach**. For each 2 m and 70 cm repeater near your station it estimates whether you can hear it and get into it. Nothing is worked out or downloaded until you press **Work it out**.

## What the words mean
| Word | Meaning |
|---|---|
| Should reach | Both directions work in at least 8 of 10 such cases |
| May reach | At least 1 in 4 |
| Unlikely | Fewer than 1 in 4 |
| Not calculated | The listed location is not usable, or terrain is missing |

**Show the path** draws the ground, with the curve of the earth, against the straight line between the antennas.

## How it works
It reads the ground along the path, works out the loss over hills, and compares the power that arrives with what an FM receiver needs. It does this for the listed point and for the highest ground near it, with the repeater antenna 10, 20 and 40 m up. Loss over terrain is the same both ways; power and noise are not. Methods: ITU-R P.526-16, P.2108-2 and P.372-18.

**What you found** can be set beside each repeater: worked, only heard, or could not reach. It stays in the data folder on your computer. After 10 marks the panel shows how the estimates did. Each mark keeps the word shown at the time, so changing a setting later does not improve the score. Marks are hidden if the station moves more than 2 km.

Enter your VHF antenna and radio under **Setup**. **Setup**, **Repeater reach** holds the distance and what surrounds your antenna.

## A building beside your antenna
Under **Setup**, **Building beside your VHF antenna**, enter its direction, distance, width, height and walls. The signal is taken to pass over the roof, around both sides and through the walls. It counts here and in the VHF/UHF coverage layer. Here the larger of this loss and the general one for your surroundings is used, not both. It is a thin upright screen in the calculation, so treat the shadow as rough.

## How far to trust it
- **It has not been compared with contacts on the air.** An error of 12 dB on a path is assumed, which may be too hopeful.
- Lists give neither the power nor the antenna height of a repeater, so 40 W and typical heights are assumed.
- Some entries are old, misplaced or set to the middle of a town. A point shared by 5 or more callsigns is not calculated, though a few of those are real shared sites.
- Trees and buildings along the way are not counted, and a building beside your own antenna counts only if you enter it.
- Noise above 250 MHz is left out, so 70 cm reads slightly high in noisy places. Land below sea level is taken as sea level.
- It covers ordinary conditions. Tropospheric openings carry signals much further.
- A repeater you should reach can still be off the air, private or need another tone.
- The [emergency view](emergency.md) shows the same estimates. Listen before you rely on a repeater.

## What is sent
The terrain server (AWS) is asked for a fixed block of map squares around the one you are in, about 15 km wide. The set is the same for every station in that square. hearham.com is asked for its whole list, once a day.

## Sources
Repeaters: hearham.com, free to use in applications. Terrain: Mapzen/Tilezen elevation tiles on AWS Open Data. Their [credit list](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) applies; United States data is from the USGS.
