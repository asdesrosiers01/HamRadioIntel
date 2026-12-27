# Tuning

Keeps click-to-tune inside the segments of your US licence class.

## Turn it on

1. Connect the radio under **Setup**, through Hamlib's `rigctld`.
2. Allow the map to tune the radio. This is off by default.
3. Choose your class under **Setup**, **Tuning**. Until you do, tuning is refused, also after an upgrade.

## What it checks

- The frequency, the mode and the width of the signal must fit inside one segment of your class. The table is under **Setup**.
- It refuses while WSJT-X on this link says it is transmitting.
- The program can send the radio only four commands: read frequency, read mode, set frequency, set mode. It cannot key the transmitter.

| Mode | Space kept, from the dial |
|---|---|
| USB voice | 4 kHz above (3 kHz on 60 m) |
| LSB voice | 4 kHz below |
| Data | 3 kHz above |
| CW | 0.5 kHz each side |
| RTTY | 3 kHz each side |
| AM | 5 kHz each side |
| FM | 10 kHz each side |

These distances are choices of this program, not FCC numbers. You can add to them, but not reduce them. The extra distance does not apply to the four 60 m channels, which are exact frequencies.

## How it picks the mode

1. The mode of the spot.
2. A mode named in the text of the spot.
3. A usual FT8 or FT4 frequency: data.
4. Below 30 MHz: SSB in your voice segment, otherwise CW.

After step 1 the button says "guessed". An FT8 spot up to 3 kHz above a usual FT8 frequency is tuned to that frequency, and an FT4 spot likewise. A spot that only says data goes to the nearer of the two. Other named modes, such as JS8 or PSK31, stay where they are. With no mode named, it does not guess on 60 m, at 10.130-10.150 MHz outside the usual digital frequencies, or above 30 MHz.

## What it does not check

- **You are responsible for where you transmit.** Split, the second VFO and the tuning knob are not checked.
- Power, antenna gain and local limits, such as those near borders and military sites. Notes remind you of some power limits.
- **Other countries.** Only FCC rules for ITU Region 2 are covered.
- Voice on 7.075-7.100 MHz, which some Pacific and Caribbean stations may use, is not offered. Nor are 2200 m, 630 m, 219-220 MHz and bands above 33 cm.

## Rules used

- [47 CFR Part 97](https://www.govinfo.gov/content/pkg/CFR-2025-title47-vol5/xml/CFR-2025-title47-vol5-part97.xml), October 2025: sections 97.301, 97.303, 97.305, 97.307 and 97.313.
- [60 m rule](https://www.govinfo.gov/content/pkg/FR-2026-01-14/html/2026-00587.htm), in force from 13 February 2026.

The program does not follow later rule changes by itself.
