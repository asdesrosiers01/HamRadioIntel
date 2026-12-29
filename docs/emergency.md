# Emergency view

One screen for the first minutes of a storm or a power failure, and a radio plan to print. Open it with **Now**, **Open emergency view**, or add `#emergency` to the address and bookmark it.

**It is a planning aid only.** Follow official warnings. It never transmits and never tunes a radio.

## Before you need it
1. Press **Get ready for offline** while the Internet works. It stores the weather, the repeaters and the terrain, and says what it could not store.
2. Press **Print**. Paper works without power.
3. Repeat both every month. Stored files are deleted after 120 days.

The background map is not stored. The page itself comes from your own computer, so it opens without the Internet as long as the program runs.

## The cards
| Card | What it shows |
|---|---|
| Weather | Every alert for your zones, not only severe ones, and the next 12 hours. United States only |
| Outages | A status board that you set by hand. **No outage service is connected.** You can add a link to your power company's map under **Setup**, **Emergency view** |
| Nets | Your own nets on now, in the next 24 hours, and those that meet only when activated |
| Repeaters | The estimate from [Repeater reach](reach.md). Those you marked as worked come first; closed and private ones are left out |
| Simplex range | How far a handheld or a mobile can talk with you directly, in 16 directions |
| Radio plan | The plan to print. **Add** on a repeater or net puts it in |

Each card shows how old it is. **"No alerts" appears only if the list was read in the last 10 minutes.** Otherwise the card says that alerts could not be checked.

"Internet at the station computer" is judged from the program's own requests in the last 10 minutes. Two failures in a row count as not working.

## The radio plan
- It is kept in `data/emergency.json` on your computer. **New plan** keeps the one before, and **Previous plan** brings it back.
- Leave TX empty for receive only. A net on a repeater is added with TX marked **Unknown**, because your net list does not hold that frequency.
- The program warns about double channel numbers, missing tones and transmit frequencies outside the amateur bands it knows. It does not check your licence. **No warning does not mean permitted.**
- The paper follows the blocks of ICS Form 205 on US Letter, landscape. It is not issued by FEMA. **Add a situation page** prints the other cards as last known.

## How far to trust it
- **Simplex range has never been compared with measured signals.** It uses the coverage map's terrain model, a 5 W handheld with a poor antenna (-5 dBi) or a 50 W mobile (0 dBi), 2 m above the ground. A signal counts as usable at -107 dBm, which is a judgement. Up to 1 in 10 spots inside the range can still be blocked.
- With no VHF antenna or radio entered under **Setup**, it assumes one and says so.
- Repeaters come from a volunteer list. hearham.com says not to rely on it for medical emergencies or life-and-death operations. A repeater can also lose power.
- Your rounded location can fall in the neighbouring county. Enter your zones under **Setup**, **Severe weather**.
- It has not been used in a real emergency.

## Who can see it
Your plan, board and notes are never sent to another service. Anyone who can open the program, for example over Tailscale, can read and change them.

While the view is open, the National Weather Service gets your location rounded to 0.1 degree and your zones. It gets the location even if you typed your zones, because the forecast needs it. Terrain squares come from AWS, and the repeater list from hearham.com once a day.

## Why there is no outage map
The sources looked at do not allow this use, have unclear terms, or were marked as sample data. See "Sources left out" in the [plan](PLAN.md).
