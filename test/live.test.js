// Weather warnings (MeteoAlarm), flood warnings (Environment Agency) and electricity (Carbon Intensity API),
// each from a real saved answer of 4 December 2026.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { fixture, mockHttp, loadLayer, freezeClock } = require('./helpers');
const { COUNTIES } = require('../scripts/lib/geo');

const json = name => JSON.parse(fixture(name));

// ---------- Weather warnings ----------

const MA = /feeds\.meteoalarm\.org\/api\/v1\/warnings\/feeds-united-kingdom/;

test('warnings: live Met Office warnings only, older versions dropped, each with the counties it covers', async t => {
    // Tuesday 1 December, 22:00: the amber rain warning for south Wales is about to start
    freezeClock(t, '2026-12-01T22:00:00Z');
    mockHttp([[MA, json('meteoalarm-uk.json')]]);
    const d = await loadLayer('warnings').fetchWarnings();
    assert.ok(d.warnings.every(w => ['yellow', 'amber', 'red'].includes(w.level)), 'Natural Resources Wales flood messages are left out');
    assert.ok(d.warnings.every(w => Date.parse(w.expires) > Date.parse('2026-12-01T22:00:00Z')), 'nothing already over');
    const amber = d.warnings.find(w => w.level === 'amber');
    assert.equal(amber.title, 'Amber rain warning');
    assert.equal(amber.type, 'rain');
    assert.equal(amber.expires, '2026-12-02T12:00:00.000Z');
    assert.ok(amber.counties.includes('mid-glamorgan') && amber.counties.includes('south-glamorgan'), amber.counties.join());
    assert.ok(!amber.counties.includes('greater-london') && !amber.counties.includes('kent'));
    assert.equal(d.warnings[0].level, 'amber', 'worst first');
    assert.equal(d.counties['mid-glamorgan'], 'amber', "a county shows its worst warning");
    assert.equal(d.counties['devon'], 'yellow');
    assert.equal(d.counties['shetland'], undefined);
    assert.ok(d.counties['lanarkshire'], 'the Scottish rain warning');
    assert.match(amber.url, /^https:\/\/www\.metoffice\.gov\.uk\//);
    assert.ok(amber.outline[0].length > 50);
});

test('warnings: an update replaces the version it names', async t => {
    freezeClock(t, '2026-11-29T12:00:00Z');
    const feed = json('meteoalarm-uk.json');
    // Put back the version of the Scottish rain warning that the saved update replaced
    const update = feed.warnings[0].alert;
    const oldId = update.references.split(/\s+/)[0].split(',')[1];
    feed.warnings.push({ alert: { ...update, identifier: oldId, references: undefined } });
    mockHttp([[MA, feed]]);
    const d = await loadLayer('warnings').fetchWarnings();
    assert.ok(!d.warnings.some(w => w.id === oldId));
    assert.ok(d.warnings.some(w => w.id === update.identifier));
});

test('warnings: none in force, a strange answer, or a warning with no outline', async t => {
    freezeClock(t, '2026-12-04T22:00:00Z');
    mockHttp([[MA, json('meteoalarm-uk.json')]]);
    const d = await loadLayer('warnings').fetchWarnings();
    assert.deepEqual(d.warnings, [], 'the fog warning ended at 06:00');
    assert.deepEqual(d.counties, {});
    mockHttp([[MA, { nope: 1 }]]);
    await assert.rejects(loadLayer('warnings').fetchWarnings(), /Warnings/);
    freezeClock(t, '2026-12-03T17:00:00Z');
    const feed = json('meteoalarm-uk.json');
    feed.warnings.find(w => /fog/.test(w.alert.info[0].event)).alert.info[0].area[0].polygon = [];
    mockHttp([[MA, feed]]);
    await assert.rejects(loadLayer('warnings').fetchWarnings(), /no area outline/);
});

// ---------- Floods ----------

const EA_FLOODS = /flood-monitoring\/id\/floods$/;
const EA_AREAS = /flood-monitoring\/id\/floodAreas\?_limit/;
const EA_AREA = /flood-monitoring\/id\/floodAreas\/([^?]+)$/;
// The saved list of areas has only the 17 in the saved warnings; pad it to a realistic size with made-up ones
function areasAnswer() {
    const a = json('ea-flood-areas.json');
    for (let i = 0; i < 1200; i++) a.items.push({ notation: `TEST${i}`, lat: 52, long: -1 });
    return a;
}
const resetAreas = () => fs.rmSync(path.join(process.env.STATE_DIR, 'cache-flood-areas.json'), { force: true });

test('floods: alerts and warnings now in force, each in its county; ended ones left out', async () => {
    resetAreas();
    mockHttp([[EA_FLOODS, json('ea-floods.json')], [EA_AREAS, areasAnswer()]]);
    const d = await loadLayer('floods').fetchFloods();
    assert.equal(d.floods.length, 8, 'nine of the 17 are "no longer in force"');
    assert.ok(d.floods.every(f => f.level === 'alert'));
    const avon = d.floods.find(f => f.id === '112WAFTUBA');
    assert.equal(avon.area, 'Upper Bristol Avon area');
    assert.equal(avon.river, 'Bristol River Avon');
    assert.equal(avon.changed, '2026-12-04T09:07:00.000Z', 'UK winter time is UTC');
    assert.ok(['wiltshire', 'gloucestershire'].includes(avon.county), avon.county);
    assert.match(avon.url, /^https:\/\/check-for-flooding\.service\.gov\.uk\/target-area\/112WAFTUBA$/);
    const total = Object.values(d.counties).reduce((s, c) => s + c.alert, 0);
    assert.equal(total, d.floods.filter(f => f.county).length);
});

test('floods: the area list is fetched weekly; a new area is asked for on its own', async t => {
    resetAreas();
    freezeClock(t, '2026-12-04T22:00:00Z');
    let listed = 0;
    const single = [];
    const areas = areasAnswer();
    const missing = json('ea-floods.json').items.find(i => i.severityLevel === 3).floodAreaID;
    const kept = areas.items.find(a => a.notation === missing);
    areas.items = areas.items.filter(a => a.notation !== missing);
    mockHttp([[EA_FLOODS, json('ea-floods.json')], [EA_AREAS, () => { listed++; return areas; }],
        [EA_AREA, url => { single.push(url.match(EA_AREA)[1]); return { items: kept }; }]]);
    const { fetchFloods } = loadLayer('floods');
    const first = await fetchFloods();
    assert.deepEqual(single, [missing]);
    assert.ok(first.floods.find(f => f.id === missing).county);
    t.mock.timers.setTime(Date.parse('2026-12-08T22:00:00Z'));
    await fetchFloods();
    assert.equal(listed, 1, 'four days later the list is reused');
    t.mock.timers.setTime(Date.parse('2026-12-12T22:00:00Z'));
    await fetchFloods();
    assert.equal(listed, 2, 'after a week it is fetched again');
});

test('floods: nothing in force needs no area list; a strange answer throws', async () => {
    resetAreas();
    const quiet = json('ea-floods.json');
    quiet.items = quiet.items.filter(i => i.severityLevel === 4);
    mockHttp([[EA_FLOODS, quiet]]);
    const d = await loadLayer('floods').fetchFloods();
    assert.deepEqual(d.floods, []);
    mockHttp([[EA_FLOODS, { items: 'x' }]]);
    await assert.rejects(loadLayer('floods').fetchFloods(), /Floods/);
});

test('londonToUtc: British Summer Time is an hour ahead', () => {
    const { londonToUtc } = loadLayer('floods');
    assert.equal(londonToUtc('2026-07-01T12:00:00'), '2026-07-01T11:00:00.000Z');
    assert.equal(londonToUtc('2026-12-01T12:00:00'), '2026-12-01T12:00:00.000Z');
    assert.equal(londonToUtc('2026-03-29T03:30:00'), '2026-03-29T02:30:00.000Z', 'just after the clocks go forward');
    assert.equal(londonToUtc('nonsense'), null);
});

// ---------- Electricity ----------

const CI_REGIONAL = /api\.carbonintensity\.org\.uk\/regional$/;
const CI_AHEAD = /api\.carbonintensity\.org\.uk\/intensity\/[^/]+\/fw24h$/;

test('electricity: every GB county gets its region; Northern Ireland has none', async t => {
    freezeClock(t, '2026-12-04T22:00:00Z');
    mockHttp([[CI_REGIONAL, json('carbon-regional.json')], [CI_AHEAD, json('carbon-fw24h.json')]]);
    const d = await loadLayer('electricity').fetchElectricity();
    for (const c of COUNTIES) assert.equal(Boolean(d.counties[c.id]), c.nation !== 'Northern Ireland', c.id);
    assert.equal(d.regions[d.counties['shetland']].name, 'North Scotland');
    assert.equal(d.regions[d.counties['shetland']].intensity, 0);
    assert.equal(d.regions[d.counties['cornwall']].name, 'South West England');
    const wales = d.regions[d.counties['south-glamorgan']];
    assert.equal(wales.intensity, 369);
    assert.equal(wales.index, 'very high');
    assert.equal(wales.mix.gas, 93.5);
    assert.equal(wales.clean, 7, 'wind 6.5% rounds to 7');
    assert.equal(d.gb.intensity, 203);
    assert.equal(d.sourceTime, '2026-12-04T21:30:00.000Z');
    assert.equal(d.forecast.length, 49);
    assert.deepEqual(d.forecast[0], ['2026-12-04T21:30:00.000Z', 203]);
});

test('electricity: a missing region or a strange answer throws', async t => {
    freezeClock(t, '2026-12-04T22:00:00Z');
    const r = json('carbon-regional.json');
    r.data[0].regions = r.data[0].regions.filter(x => x.regionid !== 13);
    mockHttp([[CI_REGIONAL, r], [CI_AHEAD, json('carbon-fw24h.json')]]);
    await assert.rejects(loadLayer('electricity').fetchElectricity(), /region 13/);
    mockHttp([[CI_REGIONAL, { data: [] }], [CI_AHEAD, json('carbon-fw24h.json')]]);
    await assert.rejects(loadLayer('electricity').fetchElectricity(), /Electricity/);
});
