// Bank holidays (Nager.Date), from real saved answers for 2026 and 2027.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, mockHttp, loadLayer, freezeClock } = require('./helpers');

const API = /date\.nager\.at\/api\/v3\/PublicHolidays\/(\d{4})\/GB/;
const server = (edit = x => x) => [[API, url => edit(JSON.parse(fixture(`nager-gb-${url.match(API)[1]}.json`)))]];

test('holidays: this year and next, each with the nations that have it', async t => {
    freezeClock(t, '2026-12-04T22:00:00Z');
    const urls = [];
    mockHttp([[API, url => { urls.push(url); return JSON.parse(fixture(`nager-gb-${url.match(API)[1]}.json`)); }]]);
    const d = await loadLayer('holidays').fetchHolidays();
    assert.deepEqual(urls.map(u => u.match(API)[1]), ['2026', '2027']);
    const on = date => d.holidays.filter(h => h.date === date);
    assert.deepEqual(on('2026-12-25')[0].nations, ['England', 'Scotland', 'Wales', 'Northern Ireland'], 'no list means everywhere');
    assert.deepEqual(on('2026-11-30')[0], { date: '2026-11-30', name: "Saint Andrew's Day", nations: ['Scotland'] });
    assert.deepEqual(on('2026-07-13')[0].nations, ['Northern Ireland']);
    assert.deepEqual(on('2026-04-06')[0].nations, ['England', 'Wales', 'Northern Ireland']);
    assert.deepEqual(d.holidays.map(h => h.date), [...d.holidays.map(h => h.date)].sort());
    assert.equal(d.holidays.length, 27);
});

test('holidays: an unknown region or a strange answer throws', async t => {
    freezeClock(t, '2026-12-04T22:00:00Z');
    mockHttp(server(rows => rows.map((h, i) => i === 1 ? { ...h, counties: ['GB-XYZ'] } : h)));
    await assert.rejects(loadLayer('holidays').fetchHolidays(), /unknown region/);
    mockHttp([[API, { status: 404 }]]);
    await assert.rejects(loadLayer('holidays').fetchHolidays(), /Holidays/);
    mockHttp(server(rows => rows.slice(0, 2)));
    await assert.rejects(loadLayer('holidays').fetchHolidays(), /too few/);
});
