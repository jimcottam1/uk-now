// Weather: Open-Meteo answers for many places at once. The saved answers are real (London and Inverness, weather
// now and forecast asked for separately, as the layer does); the fake server repeats them for every place asked for.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, mockHttp, loadLayer } = require('./helpers');
const fs = require('fs');
const path = require('path');
const { COUNTIES } = require('../scripts/lib/geo');

// Each test starts without a saved forecast
test.beforeEach(() => fs.rmSync(path.join(process.env.STATE_DIR, 'cache-weather-forecast.json'), { force: true }));

const API = /api\.open-meteo\.com\/v1\/forecast/;
const sample = url => JSON.parse(fixture(/daily=/.test(url || '') ? 'openmeteo-forecast.json' : 'openmeteo-weather.json'));
// Inverness's answer goes to places north of here, London's to the rest
const NORTH = 56.5;

/** Answer each request with one entry per requested place. */
function server({ edit = x => x, seen = [] } = {}) {
    return [[API, url => {
        seen.push(url);
        const lats = new URL(url).searchParams.get('latitude').split(',');
        const [london, inverness] = sample(url);
        return lats.map((lat, i) => edit({ ...(Number(lat) > NORTH ? inverness : london), location_id: i }, i));
    }]];
}
const north = COUNTIES.find(c => c.id === 'inverness').id;
const south = COUNTIES.find(c => c.id === 'greater-london').id;

test('every county gets weather, in batches, with times in UTC', async () => {
    const seen = [];
    mockHttp(server({ seen }));
    const d = await loadLayer('weather').fetchWeather();
    const batches = Math.ceil(COUNTIES.length / 50);
    const now = seen.filter(u => /current=/.test(u)), ahead = seen.filter(u => /daily=/.test(u));
    assert.equal(now.length, batches);
    assert.equal(ahead.length, batches);
    assert.equal(seen.length, 2 * batches, 'the weather now and the forecast are asked for separately');
    assert.match(now[0], /timezone=auto/);
    assert.match(ahead[0], /timezone=auto/);
    assert.match(decodeURIComponent(now[0]), /current=[^&]*uv_index/);
    assert.doesNotMatch(decodeURIComponent(now[0]), /is_day/, 'day or night is worked out, not asked for');
    // Open-Meteo counts a place asked for more than 10 variables as more than one call
    for (const url of [now[0], ahead[0]]) {
        const asked = new URL(url).searchParams;
        const variables = ['current', 'daily'].flatMap(k => asked.get(k)?.split(',') || []);
        assert.ok(variables.length <= 10, `${variables.length} variables in one request`);
    }
    assert.equal(Object.keys(d.counties).length, COUNTIES.length);

    const inv = d.counties[north];
    assert.equal(inv.temp, 4.2);
    assert.equal(inv.feels, 2.3);
    assert.equal(inv.isDay, false, '21:45 in December');
    assert.equal(inv.uv, 0);
    assert.equal(inv.offset, 0);
    assert.equal(inv.tz, 'Europe/London');
    assert.equal(inv.time, '2026-12-04T21:45:00.000Z');
    assert.equal(inv.daily.length, 3);
    assert.deepEqual(inv.daily[0], { date: '2026-12-04', code: 3, max: 7.5, min: 0.1, rain: 0, sunrise: '2026-12-04T08:38:00.000Z', sunset: '2026-12-04T15:35:00.000Z' });
    assert.equal(d.counties[south].temp, 11.2);
    assert.ok(d.sourceTime);
});

test('the forecast is asked for once every few hours; the weather now every run', async t => {
    const seen = [];
    mockHttp(server({ seen }));
    const { fetchWeather, DAILY_HOURS } = loadLayer('weather');
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-09T00:00:00Z') });
    const first = await fetchWeather();
    t.mock.timers.setTime(Date.parse('2026-11-09T00:00:00Z') + (DAILY_HOURS - 1) * 3600000);
    const second = await fetchWeather();
    const forecasts = () => seen.filter(u => /daily=/.test(u)).length;
    const batches = Math.ceil(COUNTIES.length / 50);
    assert.equal(seen.filter(u => /current=/.test(u)).length, 2 * batches);
    assert.equal(forecasts(), batches);
    assert.deepEqual(second.counties[north].daily, first.counties[north].daily);

    t.mock.timers.setTime(Date.parse('2026-11-09T00:00:00Z') + (DAILY_HOURS + 1) * 3600000);
    await fetchWeather();
    assert.equal(forecasts(), 2 * batches);
});

test('forecast days already over where the place is are dropped, keeping 3', async () => {
    // The forecast starts a day before Inverness's local date, as one fetched yesterday would
    mockHttp(server({ edit: p => p.daily ? ({ ...p, daily: {
        time: ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'],
        weather_code: [1, 2, 3, 0], temperature_2m_max: [20, 21, 22, 23], temperature_2m_min: [10, 11, 12, 13],
        precipitation_sum: [0, 0, 0, 0],
        sunrise: ['2026-12-03T08:37', '2026-12-04T08:38', '2026-12-05T08:39', '2026-12-06T08:41'],
        sunset: ['2026-12-03T15:36', '2026-12-04T15:35', '2026-12-05T15:34', '2026-12-06T15:34']
    } }) : (p.location_id === 0 ? { ...p, current: { ...p.current, time: '2026-12-03T23:45' } } : p) }));
    const d = await loadLayer('weather').fetchWeather();
    assert.deepEqual(d.counties[north].daily.map(x => x.date), ['2026-12-04', '2026-12-05', '2026-12-06']);
    // The first place's reading is from just before midnight, so its yesterday is still today
    assert.deepEqual(d.counties[COUNTIES[0].id].daily.map(x => x.date), ['2026-12-03', '2026-12-04', '2026-12-05']);
});

test('a failed forecast keeps the weather now, with the last forecast', async t => {
    mockHttp(server());
    const { fetchWeather, DAILY_HOURS } = loadLayer('weather');
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-09T00:00:00Z') });
    const first = await fetchWeather();

    t.mock.timers.setTime(Date.parse('2026-11-09T00:00:00Z') + (DAILY_HOURS + 1) * 3600000);
    const [now] = server();
    mockHttp([[/daily=/, { error: true, reason: 'nope' }], now]);
    const second = await fetchWeather();
    assert.equal(second.counties[north].temp, 4.2);
    assert.deepEqual(second.counties[north].daily, first.counties[north].daily);

    // With no forecast ever fetched, the weather still shows, without one
    fs.rmSync(path.join(process.env.STATE_DIR, 'cache-weather-forecast.json'), { force: true });
    const third = await fetchWeather();
    assert.equal(third.counties[north].temp, 4.2);
    assert.deepEqual(third.counties[north].daily, []);
});

test('day or night comes from the sun at each place, at the time of the reading', async () => {
    // 08:10 UTC on 4 December: the sun is up in London (sunrise 07:47) but not yet in Inverness (08:38)
    mockHttp(server({ edit: p => p.current ? ({ ...p, current: { ...p.current, time: '2026-12-04T08:10', uv_index: 0.25 } }) : p }));
    const d = await loadLayer('weather').fetchWeather();
    assert.equal(d.counties[south].isDay, true);
    assert.equal(d.counties[north].isDay, false);
    assert.equal(d.counties[south].uv, 0.25);
});

test('a broken UV reading is dropped, not the weather', async () => {
    mockHttp(server({ edit: p => p.current ? ({ ...p, current: { ...p.current, uv_index: -3 } }) : p }));
    const d = await loadLayer('weather').fetchWeather();
    assert.equal(d.counties[south].uv, null);
    assert.equal(d.counties[south].temp, 11.2);
});

test('answers are matched by location_id, not just their order', async () => {
    mockHttp([[API, url => {
        const lats = new URL(url).searchParams.get('latitude').split(',');
        const [london, inverness] = sample(url);
        return lats.map((lat, i) => ({ ...(Number(lat) > NORTH ? inverness : london), location_id: i })).reverse();
    }]]);
    const d = await loadLayer('weather').fetchWeather();
    assert.equal(d.counties[north].temp, 4.2);
    assert.equal(d.counties[south].temp, 11.2);
});

test('impossible temperatures are dropped, and too many gaps throw', async () => {
    mockHttp(server({ edit: (p, i) => i === 0 && p.current ? { ...p, current: { ...p.current, temperature_2m: 999 } } : p }));
    const d = await loadLayer('weather').fetchWeather();
    assert.equal(Object.keys(d.counties).length, COUNTIES.length - Math.ceil(COUNTIES.length / 50));

    mockHttp(server({ edit: p => p.daily ? p : ({ ...p, current: null }) }));
    await assert.rejects(loadLayer('weather').fetchWeather(), /usable weather/);
});

test('an answer for the wrong number of places throws', async () => {
    mockHttp([[API, url => sample(url)]]);
    await assert.rejects(loadLayer('weather').fetchWeather(), /different number/);
    mockHttp([[API, { error: true, reason: 'nope' }]]);
    await assert.rejects(loadLayer('weather').fetchWeather(), /Weather/);
});

test('toUtc', () => {
    const { toUtc } = loadLayer('weather');
    assert.equal(toUtc('2026-11-08T21:00', 0), '2026-11-08T21:00:00.000Z');
    assert.equal(toUtc('2026-11-09T06:00', -18000), '2026-11-09T11:00:00.000Z');
    assert.equal(toUtc('nonsense', 0), null);
});
