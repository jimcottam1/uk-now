// Polite fetching: identify ourselves, time out, and retry transient failures a couple of times.
const USER_AGENT = 'UKNow/1.0 (+https://jimcottam1.github.io/uk-now/)';
// After "too many requests" (HTTP 429), wait this long before one more try, unless the server says how long
const BUSY_WAIT_SECONDS = 60;
const MAX_BUSY_WAIT_SECONDS = 120;

/** The server's own short reason for refusing, if it gave one (Open-Meteo sends { error, reason }). */
async function reasonFrom(res) {
    try {
        const text = (await res.text()).trim();
        let reason = text;
        try { reason = JSON.parse(text)?.reason || ''; } catch { if (text.startsWith('<')) reason = ''; /* skip web pages */ }
        return String(reason).replace(/\s+/g, ' ').slice(0, 150);
    } catch {
        return '';
    }
}

/** How long a 429 asks us to wait, in seconds: its Retry-After header if it's a sensible number, else the default. */
function busyWait(res) {
    const asked = Number(res.headers?.get?.('retry-after'));
    return Number.isFinite(asked) && asked > 0 ? Math.min(asked, MAX_BUSY_WAIT_SECONDS) : BUSY_WAIT_SECONDS;
}

async function get(url, { timeoutMs = 30000, retries = 2, headers = {} } = {}) {
    let lastError;
    let waitedForBusy = false;
    for (let attempt = 0; attempt <= retries; attempt++) {
        let res;
        try {
            res = await fetch(url, {
                headers: { 'User-Agent': USER_AGENT, ...headers },
                signal: AbortSignal.timeout(timeoutMs)
            });
        } catch (error) {
            // Network trouble or a timeout: worth another go
            lastError = error;
            if (attempt < retries) await module.exports.sleep(2000 * (attempt + 1));
            continue;
        }
        if (res.ok) return res;

        const reason = await reasonFrom(res);
        lastError = new Error(`HTTP ${res.status} from ${new URL(url).host}${reason ? ` (${reason})` : ''}`);
        if (res.status === 429) {
            // Too many requests: often a short-term limit (or others sharing GitHub's addresses), so wait and
            // try once more. A daily limit won't lift until tomorrow, so don't wait for that.
            if (waitedForBusy || /daily|tomorrow/i.test(reason)) break;
            waitedForBusy = true;
            const seconds = busyWait(res);
            console.log(`  ${new URL(url).host} is busy (HTTP 429); trying again in ${seconds} s`);
            await module.exports.sleep(seconds * 1000);
            attempt--;   // the wait doesn't use up one of the ordinary retries
            continue;
        }
        // Other client errors won't fix themselves on a retry
        if (res.status >= 400 && res.status < 500) break;
        if (attempt < retries) await module.exports.sleep(2000 * (attempt + 1));
    }
    throw lastError;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJson = async (url, options) => (await get(url, options)).json();
const getText = async (url, options) => (await get(url, options)).text();
const getBuffer = async (url, options) => Buffer.from(await (await get(url, options)).arrayBuffer());

// sleep is on the exports so tests can skip the waits
module.exports = { get, getJson, getText, getBuffer, sleep, BUSY_WAIT_SECONDS };
