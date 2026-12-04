// Flood alerts and warnings in England from the Environment Agency's real-time flood-monitoring API (Open
// Government Licence, no key). Each warning names a flood area; the areas (about 4,200, with a middle point)
// change rarely, so they're fetched weekly and the point gives the county. Scotland, Wales and Northern Ireland
// have their own services and aren't covered here.
const http = require('../lib/http');
const state = require('../lib/state');
const { countyAt } = require('../lib/geo');

const SOURCE = {
    name: 'Environment Agency flood warnings (England)',
    url: 'https://check-for-flooding.service.gov.uk/',
    licence: 'Open Government Licence',
    licenceUrl: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/'
};

const API = 'https://environment.data.gov.uk/flood-monitoring/id';
const AREA_DAYS = 7;
// 1 severe flood warning, 2 flood warning, 3 flood alert; 4 "no longer in force" is left out
const LEVELS = { 1: 'severe', 2: 'warning', 3: 'alert' };
const NEAR_KM = 5;   // coastal flood areas whose middle point is just offshore

/** The EA gives UK local times without a zone ("2026-12-04T09:07:00"); turn them into UTC. */
function londonToUtc(local) {
    const t = Date.parse(`${local}Z`);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(local || '') || !Number.isFinite(t)) return null;
    // British Summer Time is an hour ahead of UTC; find which applies by asking what London's clock read then
    const offset = d => {
        const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' }).formatToParts(d);
        const h = Number(parts.find(p => p.type === 'hour').value);
        return ((h - d.getUTCHours() + 24) % 24) * 3600000;
    };
    const guess = new Date(t - offset(new Date(t)));
    return new Date(t - offset(guess)).toISOString();
}

async function fetchAreas() {
    const answer = await http.getJson(`${API}/floodAreas?_limit=10000`, { timeoutMs: 120000 });
    if (!Array.isArray(answer?.items) || answer.items.length < 1000) throw new Error('Floods: too few flood areas');
    const areas = {};
    for (const a of answer.items) {
        if (a?.notation && Number.isFinite(a.lat) && Number.isFinite(a.long)) areas[a.notation] = [Math.round(a.long * 10000) / 10000, Math.round(a.lat * 10000) / 10000];
    }
    return { updatedAt: new Date().toISOString(), areas };
}

async function fetchFloods() {
    const answer = await http.getJson(`${API}/floods`, { timeoutMs: 60000 });
    if (!Array.isArray(answer?.items)) throw new Error('Floods: unexpected Environment Agency answer');
    const active = answer.items.filter(i => LEVELS[i?.severityLevel]);
    let areas = {};
    if (active.length) {
        areas = (await state.cached('flood-areas', AREA_DAYS * 24, fetchAreas)).areas;
        // A new area not in the weekly list yet: ask for it on its own
        for (const i of active) {
            if (areas[i.floodAreaID]) continue;
            const one = await http.getJson(`${API}/floodAreas/${encodeURIComponent(i.floodAreaID)}`, { timeoutMs: 30000 });
            const a = one?.items;
            if (Number.isFinite(a?.lat) && Number.isFinite(a?.long)) areas[i.floodAreaID] = [a.long, a.lat];
        }
    }
    const floods = active.map(i => {
        const [lon, lat] = areas[i.floodAreaID] || [];
        return {
            id: String(i.floodAreaID),
            level: LEVELS[i.severityLevel],
            area: String(i.description || i.floodArea?.label || '').trim(),
            river: String(i.floodArea?.riverOrSea || '').trim() || null,
            message: String(i.message || '').replace(/\s+/g, ' ').trim().slice(0, 500),
            changed: londonToUtc(i.timeMessageChanged) || londonToUtc(i.timeRaised),
            lat: lat ?? null, lon: lon ?? null,
            county: Number.isFinite(lon) ? countyAt(lon, lat, NEAR_KM) : null,
            url: `https://check-for-flooding.service.gov.uk/target-area/${encodeURIComponent(i.floodAreaID)}`
        };
    }).sort((a, b) => Object.values(LEVELS).indexOf(a.level) - Object.values(LEVELS).indexOf(b.level) || (b.changed || '').localeCompare(a.changed || ''));
    const counties = {};
    for (const f of floods) if (f.county) {
        const c = counties[f.county] ||= { severe: 0, warning: 0, alert: 0 };
        c[f.level]++;
    }
    return {
        updatedAt: new Date().toISOString(),
        source: SOURCE,
        // A live list: as current as the fetch
        sourceTime: new Date().toISOString(),
        floods,
        counties
    };
}

module.exports = { fetchFloods, londonToUtc, SOURCE };
