# Nets

Your own net list with reminders, and the National Weather Service spotter outlook.

**All times are "by schedule".** The program cannot know whether a net is really on the air.

## Your nets

Under **Nets**, choose **Add a net**. The list starts empty.

- A net can meet every week, on some weeks of the month (such as the 2nd and 4th Wednesday, or the last Monday), or only when activated.
- It can be limited to some months.
- Times follow the time zone of the net. You see them in your local time.
- If the clock change skips the start time, the net starts at the next valid time. If the time comes twice that night, the first counts.
- **Now** shows what is on, and what starts in the next 12 hours.

The list is saved in `data/nets.json`. If that file is damaged, the page says so, and the next save keeps the old file as a copy.

### Reminders

You get one reminder for each session, 10 minutes before the start. Change the time, or turn reminders off, under **Setup**, **Nets**. Nets that meet only when activated never remind.

Reminders come only while a page is open, and for 10 minutes after. During quiet hours they are held, so add **Nets** to the exceptions if you have late nets.

### Import and export

**Export** saves your list as a file. **Import** first shows how many nets are new, and adds them only after you click. A net you changed since the export counts as new.

A made-up example:

```json
{
  "nets": [
    {
      "name": "Testville Weekly Net", "type": "Club",
      "mhz": 146.52, "mode": "FM", "tone": "100.0", "repeater": "N0CALL",
      "tz": "America/Chicago", "rule": { "kind": "weekly", "days": [3] },
      "start": "19:00", "minutes": 60, "remind": true
    },
    {
      "name": "Testville Emergency Net", "type": "ARES",
      "tz": "America/Chicago", "rule": { "kind": "monthly", "nth": [2, 4], "day": 1 },
      "start": "20:00", "minutes": 30, "months": [4, 5, 6], "remind": true
    }
  ]
}
```

Days count from 0 for Sunday. In `nth`, -1 means the last. A net that meets only when activated has `"rule": { "kind": "activated" }`.

## Spotter outlook

US only, and off until you turn it on under **Setup**, **Nets**. It shows what your National Weather Service office says about spotters:

1. The Hazardous Weather Outlook, for your forecast zone.
2. If that has no spotter statement, the spotter section of the Area Forecast Discussion, for the whole office area. It counts for 24 hours.

If neither has one, the page says that no statement was found. That does not mean spotters are not needed.

The words of the office are shown unchanged. The line above them is how this program reads them, and it can be wrong, so read the text. If one sentence says "not needed" and another says "may be needed", the need counts.

**Alert when spotters may be needed** is a separate setting. It alerts once a day for each reading of "likely" or "possible".

It is a forecast. It does not show that a net is on the air. Follow your local SKYWARN or ARES leaders.

## What is sent

- Your nets stay on this computer.
- The spotter outlook sends your rounded location to the National Weather Service to find your office. To avoid that, enter both your office and forecast zone under **Setup**, **Severe weather**. After that it asks only for the statements of your office, at most every 15 minutes.

## Sources

The spotter statements come from the [National Weather Service](https://www.weather.gov/), which does not endorse this program. SKYWARN is a registered mark of the National Weather Service.

No public net schedule allows its data to be shown here, so the page only links to the [ARRL net directory](https://www.arrl.org/arrl-net-directory-search), the [Hurricane Watch Net](https://www.hwn.org/) and the [VoIP Hurricane Net](https://voipwx.net/). It reads nothing from them.
