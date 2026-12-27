# APRS

Shows APRS stations, objects and weather on the map, from the Internet, from your own receiver, or both. Receive only: nothing is ever transmitted.

Both links are off until you turn them on under **Setup**, **APRS**. Then switch on the **APRS** layer. The **Radios** tab shows the state of each link.

## From the Internet

1. Enter your own callsign and location under **Setup**.
2. Turn on **Listen on the Internet (APRS-IS)**.
3. If you run another APRS program, choose an SSID that it does not use.

The server `rotate.aprs2.net` picks any server. For one in your region use `noam`, `soam`, `euro`, `asia` or `aunz`, each followed by `.aprs2.net`.

**What is sent:** one line of plain text, with your callsign and SSID, the name and version of this program, your location rounded to 0.1 degree, and the distance you chose. The passcode is -1, which means receive only. Nothing else is sent.

These callsigns cannot be used: N0CALL and other examples, any with `/`, SSID 0, more than 9 characters with the SSID, and 8 characters that are all 0-9 or A-F.

## From your receiver

Any program that offers KISS over TCP should work. For Dire Wolf:

1. Keep `KISSPORT 8001` in its settings, and leave `KISSCOPY` off. With it on, packets from other programs could look as if they were heard on the air.
2. Turn on **Listen to a local receiver (KISS over TCP)**. The address is `127.0.0.1` if Dire Wolf runs on this computer.

Nothing is ever sent on this connection. KISS over a USB serial port is not supported, because opening a port can key some radio interfaces.

## What "heard" means

| Mark | Meaning |
|---|---|
| Green ring | Your receiver heard the station direct |
| Yellow ring | Your receiver heard it through a digipeater |
| No ring | Known only from the Internet, or passed on by another station |

- Only your own receiver makes a ring. The Internet never adds or removes one.
- "Probably via" means that the digipeater used a general name such as WIDE2, so the one before it is shown.
- For an object, the sender was heard, not the object.
- The ring ends after 60 minutes. You can change this, and when stations fade and disappear.

## Limits

- Positions are what stations report. They can be wrong or out of date.
- A dashed circle means that the sender gave only a rough position.
- Everything is kept in memory and is gone after a restart. Packets marked `!x!` by the sender are not kept.
- Telemetry, raw GPS text and some rare packet types are not shown.
- Balloons are recognised by their symbol, or by SSID -11 together with height or climb. Neither is certain.
- Tested with simulated servers and receivers only.

Do not use this for navigation or to protect life or property.

## Credits

Thanks to the volunteers who run the APRS-IS servers and gateways.

APRS is a registered trademark of TAPR.
