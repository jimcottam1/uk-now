// Weather now and the next 3 days at a point well inside each county, from Open-Meteo.
// Free for non-commercial use, no key. Many places go in one request, but Open-Meteo counts each place as a
// call, and a place asked for more than 10 variables as more than one (14 would be 1.4). So the weather now
// (8 variables) is asked for every run, and the forecast (6 variables) only every DAILY_HOURS: with 97
// places and a run every hour that's ~2,300 + ~400 of the 10,000 calls a day allowed.
const http = require('../lib/http');
const state = require('../lib/state');
const { COUNTIES } = require('../lib/geo');
const Sky = require('../../public/sky');

const SOURCE = {
    name: 'Open-Meteo weather forecast',
    url: 'https://open-meteo.com/',
    licence: 'CC BY 4.0',
    licenceUrl: 'https://open-meteo.com/en/licence'
};

const API = 'https://api.open-meteo.com/v1/forecast';
const BATCH = 50;
// Open-Meteo counts more than 10 variables as more than one call, so day or night is worked out here from
// the sun's position rather than asked for, leaving room for the UV index
const CURRENT = 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_gusts_10m,precipitation,uv_index';
// The sun's middle is this far below the horizon at sunrise and sunset (its size, and the air bending its light)
const SUNRISE_ALTITUDE = -0.833;
const DAILY = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,sunrise,sunset';
// The forecast barely changes between runs, so it's reused for this long
const DAILY_HOURS = 6;
// Days shown. One more is fetched, so a forecast fetched before midnight still has this many from today
const FORECAST_DAYS = 3;

/** Open-Meteo gives local times ("2026-11-09T02:45") plus the offset; turn them into UTC ISO strings. */
function toUtc(local, offsetSeconds) {
    const t = Date.parse(`${local}Z`);
    return Number.isFinite(t) ? new Date(t - offsetSeconds * 1000).toISOString() : null;
}

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The days of a forecast answer, with sunrise and sunset in UTC. */
function parseDays(p) {
    const offset = p?.utc_offset_seconds;
    const d = p?.daily;
    if (!Number.isFinite(offset) || !Array.isArray(d?.time)) return null;
    return d.time.map((date, i) => ({
        date,
        code: num(d.weather_code?.[i]),
        max: num(d.temperature_2m_max?.[i]),
        min: num(d.temperature_2m_min?.[i]),
        rain: num(d.precipitation_sum?.[i]),
        // Polar day or night has no sunrise or sunset
        sunrise: d.sunrise?.[i] ? toUtc(d.sunrise[i], offset) : null,
        sunset: d.sunset?.[i] ? toUtc(d.sunset[i], offset) : null
    }));
}

function parsePlace(p, place, days) {
    const c = p?.current;
    const offset = p?.utc_offset_seconds;
    if (!c || !Number.isFinite(offset)) return null;
    const temp = num(c.temperature_2m);
    // Outside anything ever measured: a broken answer, not weather
    if (temp == null || temp < -90 || temp > 60) return null;
    const time = toUtc(c.time, offset);
    if (!time) return null;
    const uv = num(c.uv_index);
    return {
        temp,
        feels: num(c.apparent_temperature),
        humidity: num(c.relative_humidity_2m),
        code: num(c.weather_code),
        wind: num(c.wind_speed_10m),
        gust: num(c.wind_gusts_10m),
        rain: num(c.precipitation),
        uv: uv == null || uv < 0 || uv > 20 ? null : uv,
        isDay: Sky.sunAltitude(place.lat, place.lon, new Date(time)) > SUNRISE_ALTITUDE,
        time,
        offset,
        tz: typeof p.timezone === 'string' ? p.timezone : null,
        // The page takes the first day as today, so days already over where the place is are dropped
        daily: (days || []).filter(d => d.date >= c.time.slice(0, 10)).slice(0, FORECAST_DAYS)
    };
}

async function fetchBatch(places, ask) {
    const params = new URLSearchParams({
        latitude: places.map(p => p.lat).join(','),
        longitude: places.map(p => p.lon).join(','),
        ...ask, timezone: 'auto'
    });
    let answer = await http.getJson(`${API}?${params}`, { timeoutMs: 60000 });
    if (answer && !Array.isArray(answer) && places.length === 1) answer = [answer];   // one place comes back on its own
    if (!Array.isArray(answer) || answer.length !== places.length) throw new Error('Weather: Open-Meteo answered for a different number of places');
    return answer;
}

/** Fetch some fields for every place, in batches: { [county id]: that place's answer }. */
async function fetchAll(ask) {
    const answers = {};
    for (let i = 0; i < COUNTIES.length; i += BATCH) {
        const batch = COUNTIES.slice(i, i + BATCH);
        const answer = await fetchBatch(batch, ask);
        // location_id says which requested place an answer is for; fall back to the order
        batch.forEach((c, k) => { answers[c.id] = answer.find(a => a?.location_id === k) || answer[k]; });
    }
    return answers;
}

/** The next few days at every place: { updatedAt, places: { [county id]: days } }. */
async function fetchForecast() {
    const answers = await fetchAll({ daily: DAILY, forecast_days: String(FORECAST_DAYS + 1) });
    const places = {};
    for (const [id, p] of Object.entries(answers)) {
        const days = parseDays(p);
        if (days) places[id] = days;
    }
    if (Object.keys(places).length < COUNTIES.length * 0.8) throw new Error('Weather: too few places had a forecast');
    return { updatedAt: new Date().toISOString(), places };
}

/** The forecast, reused for DAILY_HOURS; if it can't be had, the last one, so the weather now still shows. */
async function forecast() {
    try {
        return (await state.cached('weather-forecast', DAILY_HOURS, fetchForecast)).places;
    } catch (error) {
        console.error(`  weather forecast: ${error.message} (using the last one)`);
        return state.read('cache-weather-forecast')?.places || {};
    }
}

async function fetchWeather() {
    const answers = await fetchAll({ current: CURRENT });
    const days = await forecast();
    const counties = {};
    for (const c of COUNTIES) {
        const parsed = parsePlace(answers[c.id], c, days[c.id]);
        if (parsed) counties[c.id] = parsed;
    }
    const got = Object.keys(counties).length;
    if (got < COUNTIES.length * 0.8) throw new Error(`Weather: only ${got} of ${COUNTIES.length} places had usable weather`);
    const times = Object.values(counties).map(c => c.time).filter(Boolean).sort();
    return {
        updatedAt: new Date().toISOString(),
        source: SOURCE,
        sourceTime: times[times.length - 1],
        counties
    };
}

module.exports = { fetchWeather, toUtc, SOURCE, DAILY_HOURS };
