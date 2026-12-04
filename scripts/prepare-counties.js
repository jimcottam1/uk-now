// Build public/data/counties.geojson: the ceremonial counties of England, the preserved counties of Wales,
// the lieutenancy areas of Scotland and the six counties of Northern Ireland, simplified for the web, each with
// a point well inside it that the weather and air quality are fetched for. Run rarely: `npm run counties`.
//
// Sources:
//   Great Britain: Ordnance Survey Boundary-Line, Supplementary_Ceremonial layer (OS OpenData, Open Government
//   Licence; contains OS data © Crown copyright and database right). Boundary-Line comes as one large zip
//   (about 740 MB) from https://osdatahub.os.uk/downloads/open/BoundaryLine (ESRI Shapefile). Unzip
//   Data/Supplementary_Ceremonial/ and pass that folder: `npm run counties -- path/to/Supplementary_Ceremonial`.
//   Northern Ireland: OSNI Open Data Largescale Boundaries, County Boundaries (© Crown copyright, Open Government
//   Licence), read from Esri Ireland's published copy as Ireland Now does.
const fs = require('fs');
const path = require('path');
const { getJson } = require('./lib/http');
const { osgbToWgs84 } = require('./lib/osgb');

const NI_SOURCE = 'https://services.arcgis.com/pMnvm7HXxTmNXxGi/arcgis/rest/services/OSNI_Open_Data_Largescale_Boundaries__County_Boundaries/FeatureServer/0/query?where=1%3D1&outFields=CountyName&outSR=4326&f=geojson';
const NI_NAMES = { ANTRIM: 'Antrim', ARMAGH: 'Armagh', DOWN: 'Down', FERMANAGH: 'Fermanagh', LONDONDERRY: 'Londonderry', TYRONE: 'Tyrone' };
const OUT = path.join(__dirname, '..', 'public', 'data', 'counties.geojson');
const TOLERANCE = 0.004;   // degrees, about 300 m
const DECIMALS = 3;        // about 100 m
const MIN_AREA = 0.0004;   // square degrees, about 3 km²: smaller islands are left off

// ---------- Shapefile and dBase readers (polygons only) ----------

function readShp(file) {
    const b = fs.readFileSync(file);
    if (b.readInt32BE(0) !== 9994) throw new Error(`${file} is not a shapefile`);
    const shapes = [];
    let o = 100;
    while (o < b.length) {
        const length = b.readInt32BE(o + 4) * 2;
        const r = o + 8;
        const type = b.readInt32LE(r);
        if (type === 5) {
            const parts = b.readInt32LE(r + 36), points = b.readInt32LE(r + 40);
            const starts = Array.from({ length: parts }, (_, i) => b.readInt32LE(r + 44 + i * 4));
            const p0 = r + 44 + parts * 4;
            const rings = starts.map((s, i) => {
                const end = i + 1 < parts ? starts[i + 1] : points;
                const ring = [];
                for (let k = s; k < end; k++) ring.push([b.readDoubleLE(p0 + k * 16), b.readDoubleLE(p0 + k * 16 + 8)]);
                return ring;
            });
            shapes.push(rings);
        } else shapes.push(null);
        o = r + length;
    }
    return shapes;
}

function readDbf(file) {
    const b = fs.readFileSync(file);
    const count = b.readUInt32LE(4), headerLength = b.readUInt16LE(8), recordLength = b.readUInt16LE(10);
    const fields = [];
    for (let o = 32; b[o] !== 0x0d; o += 32) {
        fields.push({ name: b.toString('latin1', o, o + 11).replace(/\0.*$/, ''), length: b[o + 16] });
    }
    const rows = [];
    for (let i = 0; i < count; i++) {
        let o = headerLength + i * recordLength + 1;
        const row = {};
        for (const f of fields) { row[f.name] = b.toString('latin1', o, o + f.length).trim(); o += f.length; }
        rows.push(row);
    }
    return rows;
}

// ---------- Geometry ----------

function signedArea(ring) {
    let a = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
    return a / 2;   // positive for clockwise (shapefile outer rings)
}

function ringContains(ring, x, y) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

function perpendicularDistance(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    if (dx === 0 && dy === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Douglas-Peucker, iterative so long coastlines don't overflow the stack. */
function simplify(points, tolerance) {
    if (points.length < 3) return points;
    const keep = new Uint8Array(points.length);
    keep[0] = keep[points.length - 1] = 1;
    const stack = [[0, points.length - 1]];
    while (stack.length) {
        const [first, last] = stack.pop();
        let maxDist = 0, index = -1;
        for (let i = first + 1; i < last; i++) {
            const d = perpendicularDistance(points[i], points[first], points[last]);
            if (d > maxDist) { maxDist = d; index = i; }
        }
        if (maxDist > tolerance && index !== -1) { keep[index] = 1; stack.push([first, index], [index, last]); }
    }
    return points.filter((_, i) => keep[i]);
}

const round = n => Number(n.toFixed(DECIMALS));

function cleanRing(ring) {
    const out = [];
    // Small rings get a finer tolerance, so they don't collapse
    let lo = Infinity, hi = -Infinity;
    for (const [x] of ring) { if (x < lo) lo = x; if (x > hi) hi = x; }
    const tolerance = Math.min(TOLERANCE, (hi - lo) / 20);
    for (const p of simplify(ring, tolerance)) {
        const q = [round(p[0]), round(p[1])];
        const last = out[out.length - 1];
        if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
    }
    return out.length >= 4 ? out : null;
}

/** Group rings into polygons (outer ring, then its holes), drop tiny islands, simplify. */
function toMultiPolygon(rings) {
    // Winding isn't reliable in these files, so a ring is a hole when it lies inside a bigger ring (and not in
    // one of that ring's holes, which makes it an island in a lake)
    const sorted = rings.map(r => ({ r, area: Math.abs(signedArea(r)) })).sort((x, y) => y.area - x.area);
    const biggest = sorted[0]?.area || 0;
    const polys = [];
    for (const { r, area } of sorted) {
        const [x, y] = r[0];
        const owner = polys.find(p => ringContains(p[0], x, y) && !p.slice(1).some(h => ringContains(h, x, y)));
        // The biggest piece always stays, so the City of London (under 3 km²) keeps its shape
        if (area < Math.min(MIN_AREA, biggest)) continue;
        if (owner) owner.push(r); else polys.push([r]);
    }
    const coordinates = polys.map(p => p.map(cleanRing)).filter(p => p[0]).map(p => p.filter(Boolean));
    return { type: 'MultiPolygon', coordinates };
}

/** A point well inside the biggest piece: of a grid over it, the inside point furthest from any edge. */
function innerPoint(geometry) {
    const polys = geometry.coordinates;
    const main = polys.reduce((best, p) => Math.abs(signedArea(p[0])) > Math.abs(signedArea(best[0])) ? p : best);
    const xs = main[0].map(p => p[0]), ys = main[0].map(p => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const cos = Math.cos(((y0 + y1) / 2) * Math.PI / 180);
    let best = null, bestD = -1;
    const N = 60;
    for (let i = 1; i < N; i++) for (let j = 1; j < N; j++) {
        const x = x0 + (x1 - x0) * i / N, y = y0 + (y1 - y0) * j / N;
        if (!ringContains(main[0], x, y) || main.slice(1).some(h => ringContains(h, x, y))) continue;
        let d = Infinity;
        for (const ring of main) for (let k = 1; k < ring.length; k++) {
            const a = [ring[k - 1][0] * cos, ring[k - 1][1]], b = [ring[k][0] * cos, ring[k][1]];
            d = Math.min(d, perpendicularDistance([x * cos, y], a, b));
        }
        if (d > bestD) { bestD = d; best = [x, y]; }
    }
    return { lon: Number(best[0].toFixed(3)), lat: Number(best[1].toFixed(3)) };
}

// ---------- Names ----------

const slug = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Which nation a GB area is in, from where its inner point lies: Boundary-Line gives names only. */
const SCOTLAND = new Set(['City of Aberdeen', 'Aberdeenshire', 'Angus', 'Argyll and Bute', 'Ayrshire and Arran', 'Banffshire', 'Berwickshire',
    'Caithness', 'Clackmannan', 'Dumfries', 'Dunbartonshire', 'City of Dundee', 'East Lothian', 'Fife', 'City of Glasgow', 'Inverness',
    'Kincardineshire', 'Lanarkshire', 'Midlothian', 'Moray', 'Nairn', 'Orkney', 'Perth and Kinross', 'Renfrewshire', 'Ross and Cromarty',
    'Roxburgh, Ettrick and Lauderdale', 'Shetland', 'Stirling and Falkirk', 'Sutherland', 'City of Edinburgh', 'The Stewartry of Kirkcudbright',
    'Tweeddale', 'West Lothian', 'Western Isles', 'Wigtown']);
// Boundary-Line's names, shortened where they read oddly on a map
const DISPLAY = { 'City and County of the City of London': 'City of London', 'Tyne & Wear': 'Tyne and Wear', 'Durham': 'County Durham' };
const WALES = new Set(['Clwyd', 'Dyfed', 'Gwent', 'Gwynedd', 'Mid Glamorgan', 'Powys', 'South Glamorgan', 'West Glamorgan']);

async function main() {
    const dir = process.argv[2];
    if (!dir) throw new Error('Pass the unzipped Boundary-Line Supplementary_Ceremonial folder');
    const base = path.join(dir, 'Boundary-line-ceremonial-counties_region');
    const shapes = readShp(`${base}.shp`);
    const rows = readDbf(`${base}.dbf`);
    if (shapes.length !== rows.length) throw new Error('Shapefile and table differ in length');
    const nameField = Object.keys(rows[0]).find(k => /^NAME$/i.test(k)) || Object.keys(rows[0])[0];

    const features = [];
    const unknown = [];
    shapes.forEach((rings, i) => {
        const name = rows[i][nameField];
        if (!rings || !name) return;
        const nation = SCOTLAND.has(name) ? 'Scotland' : WALES.has(name) ? 'Wales' : 'England';
        if (nation === 'England' && /^(The )?(City of [A-Z][a-z]+$|Stewartry)/.test(name)) unknown.push(name);
        const wgs = rings.map(r => r.map(([e, n]) => osgbToWgs84(e, n)));
        features.push({ name: DISPLAY[name] || name, nation, geometry: toMultiPolygon(wgs) });
    });
    if (unknown.length) console.warn(`Check the nation of: ${unknown.join(', ')}`);

    console.log('Downloading Northern Ireland counties...');
    const ni = await getJson(NI_SOURCE, { timeoutMs: 120000 });
    for (const f of ni.features) {
        const name = NI_NAMES[String(f.properties.CountyName).toUpperCase()];
        if (!name) throw new Error(`Unknown NI county ${f.properties.CountyName}`);
        const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
        features.push({ name, nation: 'Northern Ireland', geometry: toMultiPolygon(polys.flat()) });
    }

    const out = features.map(f => ({
        type: 'Feature',
        properties: { id: slug(f.name), name: f.name, nation: f.nation, ...innerPoint(f.geometry) },
        geometry: f.geometry
    })).sort((a, b) => a.properties.name.localeCompare(b.properties.name));
    const ids = new Set(out.map(f => f.properties.id));
    if (ids.size !== out.length) throw new Error('Two areas share an id');

    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify({ type: 'FeatureCollection', features: out }));
    const by = n => out.filter(f => f.properties.nation === n).length;
    console.log(`Wrote ${out.length} areas (England ${by('England')}, Scotland ${by('Scotland')}, Wales ${by('Wales')}, Northern Ireland ${by('Northern Ireland')}), ${Math.round(fs.statSync(OUT).size / 1024)} KB`);
}

if (require.main === module) {
    main().catch(error => {
        console.error(error);
        process.exit(1);
    });
}

module.exports = { readDbf };
