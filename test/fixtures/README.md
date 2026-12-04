# Test fixtures

Saved answers from the real sources, so tests never touch the network. Saved 4 December 2026 unless noted.

| File | Source | How it was made |
| --- | --- | --- |
| `openmeteo-weather.json` | `https://api.open-meteo.com/v1/forecast?latitude=51.51,57.48&longitude=-0.13,-4.22&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_gusts_10m,precipitation,uv_index&timezone=auto` | Whole answer (London, Inverness); the test repeats them for every place asked for |
| `openmeteo-forecast.json` | The same places with `daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,sunrise,sunset&forecast_days=4&timezone=auto` | Whole answer |
| `openmeteo-airquality.json` | `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=51.51,57.48&longitude=-0.13,-4.22&current=us_aqi,pm2_5,pm10` | Whole answer |
| `usgs-uk-quakes.json` | `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=2025-12-04&orderby=time&limit=500&minlatitude=49.5&maxlatitude=61.2&minlongitude=-9&maxlongitude=2.5` | Whole answer (2 quakes) |
| `nager-gb-2026.json`, `nager-gb-2027.json` | `https://date.nager.at/api/v3/PublicHolidays/<year>/GB` | Whole answers |
| `noaa-kp-forecast.json` | `https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json` | From World Now (1–10 November 2026); tests freeze the clock at 8 November 21:30 UTC |
| `ecb-daily.xml` | `https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml` | From World Now (rates for Friday 6 November 2026) |
| `windy-africa.json` | `https://api.windy.com/webcams/api/v3/webcams?limit=50&continents=AF&sortKey=popularity&sortDirection=desc&include=location,urls,player` | From World Now (no key here to save a UK one); the tests move its 8 cameras to UK places |
| `meteoalarm-uk.json` | `https://feeds.meteoalarm.org/api/v1/warnings/feeds-united-kingdom` | Whole answer (Met Office warnings of 29 November to 3 December, and Natural Resources Wales flood messages) |
| `ea-floods.json` | `https://environment.data.gov.uk/flood-monitoring/id/floods` | Whole answer (8 flood alerts, 9 no longer in force) |
| `ea-flood-areas.json` | `https://environment.data.gov.uk/flood-monitoring/id/floodAreas?_limit=10000` | Only the 17 areas in `ea-floods.json`; the tests pad it with made-up areas |
| `carbon-regional.json` | `https://api.carbonintensity.org.uk/regional` | Whole answer (21:30–22:00 UTC) |
| `carbon-fw24h.json` | `https://api.carbonintensity.org.uk/intensity/2026-12-04T22:00Z/fw24h` | Whole answer |
