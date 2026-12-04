// The polite fetcher: retries, and waiting once when a server says it's busy (HTTP 429).
// fetch and the waits are faked, so nothing touches the network or really waits.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers');
const http = require('../scripts/lib/http');

const URL_ = 'https://api.open-meteo.com/v1/forecast?latitude=1&longitude=2';

/** Answer fetches in turn from a list of [status, body, headers]; record the waits asked for. */
function fake(t, answers) {
    const calls = [], waits = [];
    t.mock.method(globalThis, 'fetch', async () => {
        const [status, body = '', headers = {}] = answers[Math.min(calls.length, answers.length - 1)];
        calls.push(status);
        return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
    });
    t.mock.method(http, 'sleep', async ms => { waits.push(ms); });
    return { calls, waits };
}

test('a busy answer (429) waits a minute, then tries once more', async t => {
    const { calls, waits } = fake(t, [[429, { error: true, reason: 'Minutely API request limit exceeded. Please try again in one minute.' }], [200, { ok: 1 }]]);
    assert.deepEqual(await http.getJson(URL_), { ok: 1 });
    assert.deepEqual(calls, [429, 200]);
    assert.deepEqual(waits, [http.BUSY_WAIT_SECONDS * 1000]);
});

test('a Retry-After header sets the wait, within reason', async t => {
    let { waits } = fake(t, [[429, '', { 'Retry-After': '5' }], [200, '{}']]);
    await http.getJson(URL_);
    assert.deepEqual(waits, [5000]);

    t.mock.restoreAll();
    ({ waits } = fake(t, [[429, '', { 'Retry-After': '86400' }], [200, '{}']]));
    await http.getJson(URL_);
    assert.deepEqual(waits, [120000]);
});

test('busy twice gives up after one wait, saying why', async t => {
    const { calls, waits } = fake(t, [[429, { error: true, reason: 'Hourly API request limit exceeded.' }]]);
    await assert.rejects(http.getJson(URL_), /HTTP 429 from api\.open-meteo\.com \(Hourly API request limit exceeded\.\)/);
    assert.deepEqual(calls, [429, 429]);
    assert.equal(waits.length, 1);
});

test('a daily limit is not waited for', async t => {
    const { calls, waits } = fake(t, [[429, { error: true, reason: 'Daily API request limit exceeded. Please try again tomorrow.' }]]);
    await assert.rejects(http.getJson(URL_), /Daily API request limit/);
    assert.deepEqual(calls, [429]);
    assert.deepEqual(waits, []);
});

test('other client errors are not retried; web pages are not quoted', async t => {
    const { calls } = fake(t, [[404, '<html><body>Not here</body></html>']]);
    await assert.rejects(http.getJson(URL_), error => error.message === 'HTTP 404 from api.open-meteo.com');
    assert.deepEqual(calls, [404]);
});

test('server errors are retried twice', async t => {
    const { calls, waits } = fake(t, [[503], [503], [200, '{"ok":2}']]);
    assert.deepEqual(await http.getJson(URL_), { ok: 2 });
    assert.deepEqual(calls, [503, 503, 200]);
    assert.deepEqual(waits, [2000, 4000]);

    t.mock.restoreAll();
    const again = fake(t, [[503]]);
    await assert.rejects(http.getJson(URL_), /HTTP 503/);
    assert.deepEqual(again.calls, [503, 503, 503]);
});
