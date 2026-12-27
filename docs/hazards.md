# Lightning, smoke and fire

**Do not use this to protect life or property.** Every source here is late, and any of them can fail.

## What it shows

| Layer | Source | Area |
|---|---|---|
| Lightning | NOAA nowCOAST / NWS Ocean Prediction Center | 110 E eastward to 0 W, 25 S to 80 N |
| Forecast smoke | National Weather Service | United States |
| Smoke seen by satellite | NOAA/NESDIS HMS | Mostly North America |
| Satellite heat spots | NASA FIRMS, NOAA-20 satellite | Contiguous United States and Hawaii |

**Now** has a short summary under **Hazards near you**. Settings are under **Setup**, **Lightning, smoke and fire**.

## Lightning alert

- It alerts when lightning is within 25 miles, and again within 10 miles. It ends after 60 minutes without lightning in that range. You can change all three.
- The data counts strikes over 15 minutes on an 8 km grid and is usually 15 to 30 minutes behind. The alert checks every 15 minutes, so it can be later still.
- "Could not be checked" does not mean there is no lightning. It is shown when the image fails or is over 45 minutes old.
- The program reads one small image and measures from your station to the nearest coloured spot. Distances can be off by a few miles.
- Near the edge of the covered area, lightning outside it is not seen.
- Alerts wait during quiet hours unless you add lightning to the exceptions under **Alerts**.

## Smoke and heat spots

- **Forecast smoke** is a forecast for this hour, not a measurement. No concentrations are shown, because the units given by the service look wrong.
- **Smoke seen by satellite** is drawn from above and does not show air quality at the ground. Today's map is often not ready, so yesterday's is shown too.
- **Satellite heat spots** can be fires, but also gas flares, industry or hot ground. Small, short or cloud-covered fires are missed. The satellite passes only a few times a day.

## Power outages

No open live source was found, so there is no layer and no alert. See [PowerOutage.us](https://poweroutage.us).

## Privacy

- For the alert, NOAA receives your location rounded to 0.1 degree.
- Your browser loads the lightning and forecast smoke images directly, so those servers see your network address and the area you are viewing.
- The other files are the same for everyone and are fetched by the program.

## Credits and terms

- **Lightning:** the service states no fees and no access constraints, and that this product suits public distribution.
- **Forecast smoke:** National Weather Service information is public domain. The service does not endorse this program.
- **Smoke seen by satellite:** a federal product offered for download. No licence statement was found.
- **Heat spots:** we acknowledge the use of data from NASA's Fire Information for Resource Management System, [FIRMS](https://www.earthdata.nasa.gov/data/tools/firms). The data is provided as is, without warranty. Read NASA's own disclaimer there.
