# UK Now

A clickable map of live public data for every county in the UK, published as a static site on GitHub Pages. It is the UK sister of [Ireland Now](https://jimcottam1.github.io/ireland-now/) and [World Now](https://jimcottam1.github.io/world-now/), and runs on the same machinery as World Now.

The map has 97 areas: England's 48 ceremonial counties, Wales's 8 preserved counties, Scotland's 35 lieutenancy areas and Northern Ireland's 6 counties. Click one for its Met Office weather warnings, flood alerts (England), weather now, 3-day forecast, daylight, air quality, how clean its electricity is, Northern Lights chance, bank holidays, earthquakes and webcams. Colour the map by warnings, floods, clean power, temperature, feels-like, rain today, wind, humidity, air quality or day length, and switch on night shading, warning areas, flood warnings, earthquakes and webcams.

## How it works

```
GitHub Actions (every hour at :17, on push, or run manually)
  scripts/build.js   fetch every layer -> site/data/*.json, copy public/ -> site/
  deploy             site/ -> GitHub Pages
```

There's no server or database. Each layer is a small script in `scripts/layers/`. If a source fails, the build keeps that layer's last good copy (marked as older data on the page) and carries on with the rest. The `state/` folder carries over between runs in the GitHub Actions cache. If a source fails for more than 24 hours, `scripts/check-sources.js` opens a GitHub issue labelled `data-source`, and closes it when the source recovers.

## Data sources

| Layer | Source | Refreshed |
| --- | --- | --- |
| Weather warnings | Met Office National Severe Weather Warnings via [MeteoAlarm](https://feeds.meteoalarm.org/) (EUMETNET, CC BY 4.0), with each warning's area outline matched to counties. The Met Office's own RSS is under `/public/data/`, which its robots.txt disallows | Hourly |
| Flood alerts and warnings | [Environment Agency flood monitoring API](https://environment.data.gov.uk/flood-monitoring/doc/reference) (Open Government Licence), England only. Flood areas (about 4,200 points) are refetched weekly to place each warning in a county | Hourly |
| Electricity | [Carbon Intensity API](https://carbonintensity.org.uk/) (NESO and University of Oxford, CC BY 4.0): carbon intensity and generation mix for 14 GB regions, matched to counties by a fixed table, and the GB forecast for the next 24 hours. Not Northern Ireland | Hourly |
| Weather now | [Open-Meteo](https://open-meteo.com/) (CC BY 4.0) at a point well inside each county | Hourly |
| Forecast, sunrise and sunset | Open-Meteo, next 3 days | Every 6 hours |
| Air quality | [Open-Meteo air quality](https://open-meteo.com/en/docs/air-quality-api) (Copernicus CAMS model estimate, US AQI) | Every 3 hours |
| Earthquakes | [USGS](https://earthquake.usgs.gov/) event catalogue, UK box, last 365 days (public domain). Lists the bigger quakes only | Every 3 hours |
| Webcams | [Windy.com Webcams API](https://api.windy.com/webcams) (free key, `WINDY_API_KEY` secret): the UK's 500 most-watched, up to 5 per county | Hourly |
| Northern Lights | [NOAA SWPC](https://www.swpc.noaa.gov/products/planetary-k-index) planetary Kp index and forecast (public domain) | Hourly |
| The pound | [ECB euro reference rates](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html), turned into what £1 buys | Every 3 hours (published on working days) |
| Bank holidays | [Nager.Date](https://date.nager.at/) for GB, by nation (free for non-profit use) | Daily |
| Night, day length, moon | Worked out in the browser (`public/sky.js`), no data source | Live |
| County boundaries | [Ordnance Survey Boundary-Line](https://www.ordnancesurvey.co.uk/products/boundary-line) (OS OpenData, Open Government Licence; contains OS data © Crown copyright and database right) and [OSNI Open Data](https://www.spatialni.gov.uk/) county boundaries (Open Government Licence), simplified to about 300 m | Fixed |

Open-Meteo use is about 3,500 of its 10,000 free calls a day at hourly runs.

## Running it

```
npm test                 # tests, no network
npm run build            # fetch everything into site/ (webcams need WINDY_API_KEY)
npx serve site           # preview at http://localhost:3000
npm run counties -- <Supplementary_Ceremonial folder>   # only if boundaries need regenerating
```

The site needs a `WINDY_API_KEY` repository secret for webcams, and GitHub Pages set to deploy from GitHub Actions.
