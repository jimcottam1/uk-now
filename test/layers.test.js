// Air quality, earthquakes and webcams, each read from a real saved answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, mockHttp, loadLayer } = require('./helpers');
const { COUNTIES } = require('../scripts/lib/geo');

const json = name => JSON.parse(fixture(name));

// ---------- Air quality ----------

const AQ = /air-quality-api\.open-meteo\.com/;
const aqServer = (edit = x => x) => [[AQ, url => {
    const n = new URL(url).searchParams.get('latitude').split(',').length;
    const [london, inverness] = json('openmeteo-airquality.json');
    return Array.from({ length: n }, (_, i) => edit({ ...(i % 2 ? inverness : london), location_id: i }, i));
}]];

test('air quality: US AQI and particles for every county, times in UTC', async () => {
    mockHttp(aqServer());
    const d = await loadLayer('airquality').fetchAirQuality();
    assert.equal(Object.keys(d.counties).length, COUNTIES.length);
    assert.deepEqual(d.counties[COUNTIES[0].id], { aqi: 64, pm25: 24.9, pm10: 29.5, time: '2026-12-04T21:00:00.000Z' });
    assert.deepEqual(d.counties[COUNTIES[1].id], { aqi: 28, pm25: 2.8, pm10: 5.3, time: '2026-12-04T21:00:00.000Z' });
    assert.equal(d.sourceTime, '2026-12-04T21:00:00.000Z');
});

test('air quality: readings off the scale are dropped; mostly missing throws', async () => {
    mockHttp(aqServer((p, i) => i === 0 ? { ...p, current: { ...p.current, us_aqi: -4 } } : p));
    const d = await loadLayer('airquality').fetchAirQuality();
    assert.ok(!d.counties[COUNTIES[0].id]);
    mockHttp(aqServer(p => ({ ...p, current: {} })));
    await assert.rejects(loadLayer('airquality').fetchAirQuality(), /Air quality/);
});

// ---------- Earthquakes ----------

const USGS = /earthquake\.usgs\.gov\/fdsnws\/event\/1\/query/;

test('earthquakes: the last year around the UK, each in its county', async () => {
    const urls = [];
    mockHttp([[USGS, url => { urls.push(url); return json('usgs-uk-quakes.json'); }]]);
    const d = await loadLayer('earthquakes').fetchEarthquakes();
    const asked = new URL(urls[0]).searchParams;
    assert.equal(asked.get('format'), 'geojson');
    assert.equal(asked.get('minlatitude'), '49.5');
    assert.equal(d.quakes.length, 2);
    const silverdale = d.quakes.find(q => q.place.includes('Silverdale'));
    assert.equal(silverdale.county, 'lancashire');
    assert.equal(silverdale.mag, 2.4);
    assert.equal(silverdale.depth, 10);
    assert.match(silverdale.url, /^https:\/\/earthquake\.usgs\.gov\//);
    assert.equal(d.quakes.find(q => q.place.includes('Comrie')).county, 'perth-and-kinross', 'the hills west of Comrie');
    assert.ok(d.quakes[0].time >= d.quakes[1].time, 'newest first');
    assert.equal(d.sourceTime, new Date(json('usgs-uk-quakes.json').metadata.generated).toISOString());
});

test('earthquakes: a strange answer throws; links off USGS are dropped; quakes far out at sea have no county', async () => {
    mockHttp([[USGS, { hello: 1 }]]);
    await assert.rejects(loadLayer('earthquakes').fetchEarthquakes(), /Earthquakes/);
    const feed = json('usgs-uk-quakes.json');
    feed.features[0].properties.url = 'https://evil.example/';
    feed.features[1].geometry.coordinates = [2.4, 55, 10];   // the middle of the North Sea
    mockHttp([[USGS, feed]]);
    const d = await loadLayer('earthquakes').fetchEarthquakes();
    assert.equal(d.quakes.find(q => q.id === feed.features[0].id).url, null);
    assert.equal(d.quakes.find(q => q.id === feed.features[1].id).county, null);
});

// ---------- Webcams ----------

const WINDY = /api\.windy\.com\/webcams\/api\/v3\/webcams/;
const withKey = fn => async t => {
    const old = process.env.WINDY_API_KEY;
    process.env.WINDY_API_KEY = 'test-windy-key';
    try { await fn(t); } finally { if (old === undefined) delete process.env.WINDY_API_KEY; else process.env.WINDY_API_KEY = old; }
};
// The saved answer is a real Windy one (South Africa); its cameras are moved to UK places here
const PLACES = [[-0.1276, 51.5072], [-5.93, 54.597], [-3.19, 55.953], [-3.18, 51.48], [1.75, 52.45], [-4.5, 54.25], [-1.29, 60.15], [-0.14, 51.5]];
function ukCams(total) {
    const a = json('windy-africa.json');
    a.webcams = a.webcams.map((w, i) => ({ ...w, location: { ...w.location, country_code: 'GB', longitude: PLACES[i][0], latitude: PLACES[i][1] } }));
    if (total != null) a.total = total;
    return a;
}

test('webcams: UK cameras by county, the key only in a header, pages until the total', withKey(async () => {
    const urls = [];
    mockHttp([[WINDY, url => { urls.push(url); return ukCams(120); }]]);
    const d = await loadLayer('webcams').fetchWebcams();
    assert.equal(urls.length, 3, '120 cameras is three pages of 50');
    assert.ok(urls.every(u => new URL(u).searchParams.get('countries') === 'GB' && /sortKey=popularity/.test(u) && !u.includes('test-windy-key')));
    assert.equal(d.webcams.length, 7, 'the same camera on every page is kept once; the Isle of Man one is left out');
    const by = county => d.webcams.filter(w => w.county === county);
    assert.equal(by('greater-london').length, 2);
    assert.equal(by('antrim').length, 1);
    assert.equal(by('suffolk').length, 1, 'a camera just off the coast still counts');
    const first = d.webcams.find(w => w.id === json('windy-africa.json').webcams[0].webcamId);
    assert.equal(first.name, 'Table mountain - Cape Town');
    assert.match(first.player, /^https:\/\/webcams\.windy\.com\/webcams\/public\/embed\/player\/\d+\/day$/);
    assert.ok(!('views' in first));
}));

test('webcams: at most five per county, the most watched', withKey(async () => {
    const a = ukCams();
    const one = a.webcams[0];
    a.webcams = Array.from({ length: 7 }, (_, i) => ({ ...one, webcamId: 100 + i, viewCount: i, player: { day: `https://webcams.windy.com/webcams/public/embed/player/${100 + i}/day` } }));
    mockHttp([[WINDY, a]]);
    const d = await loadLayer('webcams').fetchWebcams();
    assert.deepEqual(d.webcams.map(w => w.id).sort(), [102, 103, 104, 105, 106]);
}));

test('webcams: tidy names', () => {
    const { tidyName } = loadLayer('webcams');
    assert.deepEqual(tidyName('St. Gallen › East: Klosterplatz'), { name: 'Klosterplatz', place: 'St. Gallen' });
    assert.deepEqual(tidyName('Tramore › South'), { name: 'Tramore, looking south', place: null });
    assert.deepEqual(tidyName(''), { name: 'Webcam', place: null });
});

test('webcams: no key, or a strange answer, throws', async () => {
    const old = process.env.WINDY_API_KEY;
    delete process.env.WINDY_API_KEY;
    try {
        mockHttp([]);
        await assert.rejects(loadLayer('webcams').fetchWebcams(), /WINDY_API_KEY is not set/);
    } finally { if (old !== undefined) process.env.WINDY_API_KEY = old; }
    await withKey(async () => {
        mockHttp([[WINDY, { nope: 1 }]]);
        await assert.rejects(loadLayer('webcams').fetchWebcams(), /Webcams/);
    })();
});
