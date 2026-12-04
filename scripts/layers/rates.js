// The pound against the euro and the US dollar: the European Central Bank's euro reference rates, published
// around 16:00 Central European Time on working days. Reuse is allowed with the ECB credited as the source.
const http = require('../lib/http');

const SOURCE = {
    name: 'European Central Bank euro reference rates',
    url: 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html',
    licence: 'ECB, reuse with the source credited',
    licenceUrl: 'https://www.ecb.europa.eu/services/disclaimer/html/index.en.html'
};

const FEED = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
// What a pound buys, shown on the page
const SHOW = ['EUR', 'USD', 'JPY', 'CHF', 'CAD', 'AUD', 'CNY', 'INR'];

/** Read the reference date and rates out of the ECB's small XML file. */
function parseEcb(xml) {
    const date = (String(xml).match(/<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/) || [])[1];
    const rates = { EUR: 1 };
    for (const [, code, rate] of String(xml).matchAll(/<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) {
        const n = Number(rate);
        if (Number.isFinite(n) && n > 0) rates[code] = n;
    }
    return { date, rates };
}

async function fetchRates() {
    const { date, rates } = parseEcb(await http.getText(FEED, { timeoutMs: 30000 }));
    if (!date) throw new Error('Rates: no reference date in the ECB file');
    if (!rates.GBP || !rates.USD) throw new Error('Rates: no pound or dollar in the ECB file');
    // ECB rates are per euro; a pound buys rate / GBP of each
    const perPound = {};
    for (const code of SHOW) if (rates[code]) perPound[code] = rates[code] / rates.GBP;
    return {
        updatedAt: new Date().toISOString(),
        source: SOURCE,
        // Rates are set at 14:15 CET and published around 16:00 CET (15:00 UTC in winter)
        sourceTime: `${date}T15:00:00.000Z`,
        date,
        perPound
    };
}

module.exports = { fetchRates, parseEcb, SOURCE };
