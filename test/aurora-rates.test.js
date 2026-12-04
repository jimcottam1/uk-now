// Northern Lights (NOAA Kp) and the pound (ECB), from real saved answers.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, mockHttp, loadLayer, freezeClock } = require('./helpers');

// ---------- Northern Lights ----------

const KP = /services\.swpc\.noaa\.gov/;
const kpRows = () => JSON.parse(fixture('noaa-kp-forecast.json'));

test('aurora: Kp now is the latest observed or estimated value; the next 24 hours peak', async t => {
    freezeClock(t, '2026-11-08T21:30:00Z');
    // Run in a time zone far from UTC, so reading NOAA's times as local time would show up
    const tz = process.env.TZ;
    process.env.TZ = 'Asia/Kolkata';
    t.after(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
    mockHttp([[KP, kpRows()]]);
    const d = await loadLayer('aurora').fetchAurora();
    assert.equal(d.kpNow, 4.67);
    assert.equal(d.kpNowTime, '2026-11-08T21:00:00.000Z', 'NOAA times are UTC');
    // Nothing higher than now is forecast for the next day, so the peak is now
    assert.equal(d.kpMax, 4.67);
    assert.equal(d.sourceTime, d.kpNowTime);
    assert.ok(d.series.length >= 8 && d.series.every(([iso, kp]) => iso.endsWith('Z') && kp >= 0 && kp <= 9));
    assert.ok(d.series.some(([, , predicted]) => predicted) && d.series.some(([, , predicted]) => !predicted));
});

test('aurora: a forecast storm is the peak, with its time', async t => {
    freezeClock(t, '2026-11-08T21:30:00Z');
    const rows = kpRows().map(r => r.time_tag === '2026-11-09T06:00:00' ? { ...r, kp: 6.33 } : r);
    mockHttp([[KP, rows]]);
    const d = await loadLayer('aurora').fetchAurora();
    assert.equal(d.kpMax, 6.33);
    assert.equal(d.kpMaxTime, '2026-11-09T06:00:00.000Z');
});

test('aurora: no observed values, or nonsense, throws', async () => {
    mockHttp([[KP, kpRows().filter(r => r.observed === 'predicted')]]);
    await assert.rejects(loadLayer('aurora').fetchAurora(), /no observed values/);
    mockHttp([[KP, { oops: 1 }]]);
    await assert.rejects(loadLayer('aurora').fetchAurora(), /Aurora/);
});

// ---------- Exchange rates ----------

const ECB = /ecb\.europa\.eu\/stats\/eurofxref/;

test('rates: what a pound buys, from the euro reference rates', async () => {
    mockHttp([[ECB, fixture('ecb-daily.xml')]]);
    const d = await loadLayer('rates').fetchRates();
    assert.equal(d.date, '2026-11-06');
    assert.equal(d.sourceTime, '2026-11-06T15:00:00.000Z');
    assert.equal(d.perPound.EUR, 1 / 0.83415);
    assert.equal(d.perPound.USD, 1.1165 / 0.83415);
    assert.ok(d.perPound.JPY > 100);
    assert.equal(d.perPound.GBP, undefined);
});

test('rates: a file without a date, or without the pound, throws', async () => {
    mockHttp([[ECB, '<html>Maintenance</html>']]);
    await assert.rejects(loadLayer('rates').fetchRates(), /no reference date/);
    mockHttp([[ECB, "<Cube time='2026-11-06'><Cube currency='USD' rate='1.1'/></Cube>"]]);
    await assert.rejects(loadLayer('rates').fetchRates(), /no pound/);
});
