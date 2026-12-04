// Met Office weather warnings (yellow, amber, red) from MeteoAlarm's UK feed (EUMETNET, CC BY 4.0). The Met
// Office's own RSS sits under /public/data/, which its robots.txt disallows, so it isn't used. Each warning comes
// with the outline of the area it covers; a county is under a warning when the two shapes overlap.
// The feed also carries Natural Resources Wales flood messages; those are left to a flood layer.
const fs = require('fs');
const path = require('path');
const http = require('../lib/http');
const { COUNTIES } = require('../lib/geo');

const SOURCE = {
    name: 'Met Office weather warnings via MeteoAlarm (EUMETNET)',
    url: 'https://meteoalarm.org/en/live/region/UK',
    licence: 'CC BY 4.0',
    licenceUrl: 'https://creativecommons.org/licenses/by/4.0/'
};

const FEED = 'https://feeds.meteoalarm.org/api/v1/warnings/feeds-united-kingdom';
const LEVELS = { 2: 'yellow', 3: 'amber', 4: 'red' };
const MET_OFFICE = 'https://www.metoffice.gov.uk/weather/warnings-and-advice/uk-warnings';

const shapes = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'data', 'counties.geojson'), 'utf8')).features;

function ringContains(ring, x, y) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

/** CAP polygons are "lat,lon lat,lon ..."; give [[lon, lat], ...] or null. */
function parsePolygon(text) {
    const ring = String(text || '').trim().split(/\s+/).map(pair => pair.split(',').map(Number)).map(([lat, lon]) => [lon, lat]);
    return ring.length >= 4 && ring.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)) ? ring : null;
}

/** Counties a warning area overlaps: a corner of one inside the other (fine at these sizes). */
function countiesUnder(rings) {
    const hit = [];
    for (const f of shapes) {
        const polys = f.geometry.coordinates;
        const overlaps = rings.some(ring =>
            ring.some(([x, y]) => polys.some(p => ringContains(p[0], x, y) && !p.slice(1).some(h => ringContains(h, x, y))))
            || polys.some(p => p[0].some(([x, y]) => ringContains(ring, x, y)))
            || ringContains(ring, f.properties.lon, f.properties.lat));
        if (overlaps) hit.push(f.properties.id);
    }
    return hit;
}

const param = (info, name) => (info.parameter || []).filter(p => p?.valueName === name).map(p => String(p.value));

function parseWarning(alert, now) {
    if (alert?.status !== 'Actual' || alert.msgType === 'Cancel') return null;
    const info = (alert.info || []).find(i => /^en/i.test(i?.language || '')) || alert.info?.[0];
    if (!info || !/Met Office/i.test(info.senderName || '')) return null;
    const level = Number((param(info, 'awareness_level')[0] || '').split(';')[0]);
    if (!LEVELS[level]) return null;
    const expires = Date.parse(info.expires);
    if (!Number.isFinite(expires) || expires <= now) return null;
    const onset = Date.parse(info.onset || info.effective || alert.sent);
    const rings = (info.area || []).flatMap(a => (a.polygon || []).map(parsePolygon)).filter(Boolean);
    if (!rings.length) throw new Error(`Warnings: no area outline for ${alert.identifier}`);
    const type = (param(info, 'awareness_type')[0] || '').split(';')[1]?.trim().toLowerCase() || 'weather';
    return {
        id: String(alert.identifier),
        level: LEVELS[level],
        type,
        title: String(info.event || `${LEVELS[level]} ${type} warning`).trim(),
        headline: String(info.headline || '').replace(/:\s*UPDATED$/i, '').trim(),
        description: String(info.description || '').replace(/\s+/g, ' ').trim().slice(0, 600),
        impacts: param(info, 'impacts').slice(0, 6),
        areas: (info.area || []).map(a => a.areaDesc).filter(Boolean).join(' | '),
        onset: Number.isFinite(onset) ? new Date(onset).toISOString() : null,
        expires: new Date(expires).toISOString(),
        sent: new Date(Date.parse(alert.sent)).toISOString(),
        url: MET_OFFICE,
        counties: countiesUnder(rings),
        // Kept for the map: the outline, rounded to about 100 m
        outline: rings.map(r => r.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]))
    };
}

async function fetchWarnings() {
    const feed = await http.getJson(FEED, { timeoutMs: 30000 });
    if (!Array.isArray(feed?.warnings)) throw new Error('Warnings: unexpected MeteoAlarm answer');
    const now = Date.now();
    // An update names the versions it replaces ("sender,identifier,sent" triples); those are dropped
    const replaced = new Set(feed.warnings.flatMap(w => String(w?.alert?.references || '').split(/\s+/).map(r => r.split(',')[1]).filter(Boolean)));
    const warnings = feed.warnings.map(w => w?.alert).filter(a => a && !replaced.has(a.identifier)).map(a => parseWarning(a, now)).filter(Boolean);
    const order = { red: 0, amber: 1, yellow: 2 };
    warnings.sort((a, b) => order[a.level] - order[b.level] || a.onset?.localeCompare(b.onset || '') || 0);
    // Worst level now or later for each county
    const counties = {};
    for (const w of warnings) for (const id of w.counties) if (!counties[id] || order[w.level] < order[counties[id]]) counties[id] = w.level;
    const sent = feed.warnings.map(w => Date.parse(w?.alert?.sent)).filter(Number.isFinite);
    return {
        updatedAt: new Date().toISOString(),
        source: SOURCE,
        // The feed is current as of the fetch; its newest message says when the Met Office last changed anything
        sourceTime: new Date().toISOString(),
        lastChange: sent.length ? new Date(Math.max(...sent)).toISOString() : null,
        warnings,
        counties
    };
}

module.exports = { fetchWarnings, parsePolygon, SOURCE };
