// How clean Great Britain's electricity is right now: the Carbon Intensity API (National Energy System Operator
// with the University of Oxford and others, CC BY 4.0, no key). Grams of CO2 per kWh and the generation mix for
// 14 regions, which follow the electricity distribution areas, plus the national forecast for the next 24 hours.
// Northern Ireland is on the all-island grid, not Great Britain's, so it isn't covered.
const http = require('../lib/http');
const { COUNTIES } = require('../lib/geo');

const SOURCE = {
    name: 'Carbon Intensity API (NESO, University of Oxford)',
    url: 'https://carbonintensity.org.uk/',
    licence: 'CC BY 4.0',
    licenceUrl: 'https://creativecommons.org/licenses/by/4.0/'
};

const API = 'https://api.carbonintensity.org.uk';

// Which distribution region each county is mostly in. The regions follow the old electricity boards, not county
// lines, so a few counties (Powys, North Yorkshire, Lincolnshire, Gloucestershire, Buckinghamshire, Surrey) are split
// and given the region covering most of their people.
const REGION_OF = {
    1: ['shetland', 'orkney', 'caithness', 'sutherland', 'ross-and-cromarty', 'inverness', 'nairn', 'moray', 'banffshire', 'aberdeenshire',
        'city-of-aberdeen', 'kincardineshire', 'angus', 'city-of-dundee', 'perth-and-kinross', 'western-isles', 'argyll-and-bute'],
    2: ['stirling-and-falkirk', 'clackmannan', 'fife', 'east-lothian', 'midlothian', 'west-lothian', 'city-of-edinburgh', 'lanarkshire',
        'city-of-glasgow', 'dunbartonshire', 'renfrewshire', 'ayrshire-and-arran', 'dumfries', 'the-stewartry-of-kirkcudbright', 'wigtown',
        'berwickshire', 'roxburgh-ettrick-and-lauderdale', 'tweeddale'],
    3: ['cumbria', 'lancashire', 'greater-manchester'],
    4: ['northumberland', 'tyne-and-wear', 'county-durham'],
    5: ['north-yorkshire', 'west-yorkshire', 'south-yorkshire', 'east-riding-of-yorkshire'],
    6: ['merseyside', 'cheshire', 'gwynedd', 'clwyd', 'powys'],
    7: ['south-glamorgan', 'mid-glamorgan', 'west-glamorgan', 'gwent', 'dyfed'],
    8: ['west-midlands', 'staffordshire', 'worcestershire', 'herefordshire', 'shropshire', 'warwickshire'],
    9: ['derbyshire', 'nottinghamshire', 'leicestershire', 'rutland', 'northamptonshire', 'lincolnshire'],
    10: ['norfolk', 'suffolk', 'essex', 'cambridgeshire', 'hertfordshire', 'bedfordshire'],
    11: ['cornwall', 'devon', 'somerset', 'bristol', 'gloucestershire'],
    12: ['hampshire', 'isle-of-wight', 'berkshire', 'oxfordshire', 'wiltshire', 'dorset', 'buckinghamshire'],
    13: ['greater-london', 'city-of-london'],
    14: ['kent', 'east-sussex', 'west-sussex', 'surrey']
};
const FUELS = ['gas', 'coal', 'biomass', 'nuclear', 'hydro', 'imports', 'other', 'wind', 'solar'];
const CLEAN = ['nuclear', 'hydro', 'wind', 'solar'];
const INDEX = ['very low', 'low', 'moderate', 'high', 'very high'];

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const utc = s => { const t = Date.parse(String(s || '').replace(/Z?$/, 'Z')); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

function parseRegion(r) {
    const intensity = num(r?.intensity?.forecast);
    if (intensity == null || intensity < 0 || intensity > 1500 || !INDEX.includes(r.intensity.index)) return null;
    const mix = {};
    for (const g of r.generationmix || []) if (FUELS.includes(g?.fuel) && num(g.perc) != null) mix[g.fuel] = g.perc;
    return {
        id: r.regionid,
        name: String(r.shortname || '').trim(),
        intensity,
        index: r.intensity.index,
        mix,
        clean: Math.round(CLEAN.reduce((s, f) => s + (mix[f] || 0), 0))
    };
}

async function fetchElectricity() {
    const regional = await http.getJson(`${API}/regional`, { timeoutMs: 30000 });
    const now = regional?.data?.[0];
    if (!Array.isArray(now?.regions)) throw new Error('Electricity: unexpected regional answer');
    const regions = {};
    for (const r of now.regions) { const p = parseRegion(r); if (p) regions[p.id] = p; }
    for (const id of Object.keys(REGION_OF)) if (!regions[id]) throw new Error(`Electricity: no figure for region ${id}`);
    const gb = regions[18] || null;

    // The next 24 hours for Great Britain, half-hour by half-hour, for the cleanest time to use power
    const from = new Date().toISOString().slice(0, 16) + 'Z';
    const ahead = await http.getJson(`${API}/intensity/${from}/fw24h`, { timeoutMs: 30000 });
    const forecast = (Array.isArray(ahead?.data) ? ahead.data : [])
        .map(d => [utc(d?.from), num(d?.intensity?.forecast)]).filter(([t, v]) => t && v != null);

    const counties = {};
    for (const [region, ids] of Object.entries(REGION_OF)) for (const id of ids) counties[id] = Number(region);
    const known = new Set(COUNTIES.map(c => c.id));
    const unknown = Object.keys(counties).filter(id => !known.has(id));
    if (unknown.length) throw new Error(`Electricity: unknown counties ${unknown.join(', ')}`);

    return {
        updatedAt: new Date().toISOString(),
        source: SOURCE,
        // The half-hour the figures are for
        sourceTime: utc(now.from),
        periodEnd: utc(now.to),
        gb,
        regions: Object.fromEntries(Object.entries(regions).filter(([id]) => REGION_OF[id])),
        counties,
        forecast
    };
}

module.exports = { fetchElectricity, REGION_OF, SOURCE };
