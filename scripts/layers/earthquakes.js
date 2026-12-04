// Earthquakes in and around the UK in the last year: the USGS earthquake catalogue (its FDSN event query; USGS
// has no robots.txt and the service is public domain). It lists the bigger UK quakes, about magnitude 2.5 and up;
// the British Geological Survey records many smaller ones that USGS doesn't carry.
const http = require('../lib/http');
const { countyAt } = require('../lib/geo');

const SOURCE = {
    name: 'USGS Earthquake Hazards Program',
    url: 'https://earthquake.usgs.gov/earthquakes/search/',
    licence: 'US government public domain'
};

const API = 'https://earthquake.usgs.gov/fdsnws/event/1/query';
// The UK, Northern Ireland and their near waters
const BOX = { minlatitude: 49.5, maxlatitude: 61.2, minlongitude: -9, maxlongitude: 2.5 };
const DAYS = 365;
const NEAR_KM = 40;   // offshore quakes count for a county this close to its coast

async function fetchEarthquakes() {
    const start = new Date(Date.now() - DAYS * 86400000).toISOString().slice(0, 10);
    const params = new URLSearchParams({ format: 'geojson', starttime: start, orderby: 'time', limit: '500', ...BOX });
    const feed = await http.getJson(`${API}?${params}`, { timeoutMs: 60000 });
    if (feed?.type !== 'FeatureCollection' || !Array.isArray(feed.features)) throw new Error('Earthquakes: unexpected USGS answer');
    const generated = feed.metadata?.generated;
    if (!Number.isFinite(generated)) throw new Error('Earthquakes: no feed time');

    const quakes = [];
    for (const f of feed.features) {
        const p = f?.properties || {};
        const [lon, lat, depth] = f?.geometry?.coordinates || [];
        if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(p.mag) || !Number.isFinite(p.time)) continue;
        quakes.push({
            id: String(f.id),
            mag: Math.round(p.mag * 10) / 10,
            place: String(p.place || '').trim(),
            time: new Date(p.time).toISOString(),
            lat, lon,
            depth: Number.isFinite(depth) ? Math.round(depth) : null,
            // Only ever link to the USGS event page
            url: /^https:\/\/earthquake\.usgs\.gov\//.test(p.url || '') ? p.url : null,
            county: countyAt(lon, lat, NEAR_KM)
        });
    }
    if (feed.features.length && !quakes.length) throw new Error('Earthquakes: no usable quakes in the feed');
    quakes.sort((a, b) => b.time.localeCompare(a.time));
    return { updatedAt: new Date().toISOString(), source: SOURCE, sourceTime: new Date(generated).toISOString(), days: DAYS, quakes };
}

module.exports = { fetchEarthquakes, SOURCE };
