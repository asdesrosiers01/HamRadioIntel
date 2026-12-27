# Moon and meteors

Moonbounce windows and meteor showers, worked out on this computer. Nothing is downloaded or sent, and there are no alerts.

## Where to find it

- **Sky** has the panels **Moonbounce** and **Meteor showers**. Enter the grid square of the station you want to work, such as AA00. Without one, the times are for your station alone.
- **Now** shows **Sky today** when a moon window is open or starts within 24 hours, or a shower is within a day of its peak.
- The limits are under **Setup**, **Moon and meteors**.

## What is calculated

| Item | How |
|---|---|
| Moon elevation | From the ground, not the Earth's centre. Accurate to about 0.15 degree. Hills and the bending of radio waves are ignored. |
| Windows | Checked for each minute of the next 7 days. Both stations must have the moon at or above your limit. |
| Distance loss | Extra echo loss compared with the moon at 356,903 km. It is not the full loss of signal, because sky noise is not included. |
| Path loss | Echo loss between two isotropic antennas, with 6.5% of the signal reflected. |
| Doppler | Your own echo. Approximate, for 50 to 450 MHz only. |
| Sky noise note | The moon is near the bright centre of the Milky Way. |
| Sun note | The moon is close to the sun, which adds noise. |
| Shower peak | When the sun reaches the position listed for the shower. Published times can differ, so three showers show only a date. |
| Radiant | Where the meteors seem to come from. It moves from day to day, so it is shown only close to the peak. With a partner grid, it is for the middle of the path. |

- The hourly rate is what one person could see at the peak, under a perfect dark sky. It is not the rate today, and not a radio rate.
- A higher radiant is not always better for scatter. One straight overhead gives poor geometry, so the program gives no score.
- Shower peaks in years other than 2027 are calculated from the 2027 calendar.

These results have not been compared with contacts on the air.

## Credits

- Shower data: ten rows of Table 5, 2027 Meteor Shower Calendar. [Source: International Meteor Organization (IMO) - www.imo.net](https://www.imo.net). See the [calendar](https://www.imo.net/files/meteor-shower/cal2027.pdf) and the [terms for IMO data](https://www.imo.net/about/using-imo-data/). The MIT licence of this program does not cover this table.
- Methods: ARRL Handbook (moonbounce), ITU-R P.843 (meteor-burst) and the IMO Handbook.
