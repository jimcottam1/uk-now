// County shapes and lookups, and the British National Grid conversion used to make them.
const test = require('node:test');
const assert = require('node:assert/strict');
const { COUNTIES, byId, NATIONS, countyAt, countyHas } = require('../scripts/lib/geo');
const { osgbToWgs84 } = require('../scripts/lib/osgb');

test('97 areas: England 48, Scotland 35, Wales 8, Northern Ireland 6', () => {
    const count = n => COUNTIES.filter(c => c.nation === n).length;
    assert.deepEqual(NATIONS.map(count), [48, 35, 8, 6]);
    assert.equal(new Set(COUNTIES.map(c => c.id)).size, COUNTIES.length);
    for (const c of COUNTIES) {
        assert.ok(Number.isFinite(c.lat) && Number.isFinite(c.lon), c.id);
        // Each county's own weather point lies inside it
        assert.equal(countyAt(c.lon, c.lat), c.id, `${c.id}'s point is inside it`);
    }
});

test('countyAt: towns land in the right county; the sea and Ireland belong to none', () => {
    assert.equal(countyAt(-0.1276, 51.5072), 'greater-london', 'Charing Cross');
    assert.equal(countyAt(-0.0918, 51.5155), 'city-of-london', 'Guildhall, inside the hole in Greater London');
    assert.equal(countyAt(-5.93, 54.597), 'antrim', 'Belfast city hall');
    assert.equal(countyAt(-3.19, 55.953), 'city-of-edinburgh');
    assert.equal(countyAt(-3.18, 51.48), 'south-glamorgan', 'Cardiff');
    assert.equal(countyAt(-1.2577, 51.752), 'oxfordshire');
    assert.equal(countyAt(-1.29, 60.15), 'shetland');
    assert.equal(countyAt(-6.26, 53.35), null, 'Dublin');
    assert.equal(countyAt(-4.5, 54.25), null, 'the Isle of Man is not in the UK');
    assert.equal(countyAt(-2, 52.5, 0), 'west-midlands');
    assert.equal(countyAt(1.75, 52.45, 10), 'suffolk', 'just off Lowestoft, within 10 km');
    assert.equal(countyAt(2.4, 52.45, 10), null, 'far out in the North Sea');
    assert.equal(byId.down.nation, 'Northern Ireland');
    assert.equal(countyHas('greater-london', -0.0918, 51.5155), false, 'the City is a hole in Greater London');
    assert.equal(countyHas('greater-london', -0.1276, 51.5072), true);
});

test('osgbToWgs84: Ordnance Survey grid to GPS within a few metres', () => {
    // Big Ben: TQ 30268 79640
    const [lon, lat] = osgbToWgs84(530268, 179640);
    assert.ok(Math.abs(lon - -0.1246) < 0.0002 && Math.abs(lat - 51.5007) < 0.0002, `${lon}, ${lat}`);
    // Ben Nevis summit: NN 16672 71270, 56.7969 N, 5.0036 W
    const [lon2, lat2] = osgbToWgs84(216672, 771270);
    assert.ok(Math.abs(lon2 - -5.0036) < 0.0003 && Math.abs(lat2 - 56.7969) < 0.0003, `${lon2}, ${lat2}`);
});
