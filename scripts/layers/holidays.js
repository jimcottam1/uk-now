// Bank holidays in each UK nation, this year and next, from Nager.Date (free for private and non-profit
// projects; no key). Nager lists which nations each holiday is for (GB-ENG, GB-SCT, GB-WLS, GB-NIR); a holiday
// with no list is for all four.
const http = require('../lib/http');

const SOURCE = {
    name: 'Nager.Date public holidays',
    url: 'https://date.nager.at/',
    licence: 'free for non-profit use',
    licenceUrl: 'https://nagerholidays.com/TermsOfService'
};

const API = 'https://date.nager.at/api/v3/PublicHolidays';
const NATIONS = { 'GB-ENG': 'England', 'GB-SCT': 'Scotland', 'GB-WLS': 'Wales', 'GB-NIR': 'Northern Ireland' };
const ALL = Object.values(NATIONS);
const DAY_OFF = new Set(['Public', 'Bank']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseHoliday(h) {
    if (!DATE.test(h?.date || '') || typeof h.name !== 'string' || !h.name.trim()) return null;
    if (!Array.isArray(h.types) || !h.types.some(t => DAY_OFF.has(t))) return null;
    let nations = ALL;
    if (Array.isArray(h.counties) && h.counties.length) {
        nations = h.counties.map(c => NATIONS[c]).filter(Boolean);
        // A code we don't know means Nager has changed something: better to fail than show a holiday wrongly
        if (nations.length !== h.counties.length) throw new Error(`Holidays: unknown region in ${h.counties.join(', ')}`);
    }
    return { date: h.date, name: h.name.trim(), nations };
}

async function fetchHolidays() {
    const year = new Date().getUTCFullYear();
    const holidays = [];
    for (const y of [year, year + 1]) {
        const rows = await http.getJson(`${API}/${y}/GB`, { timeoutMs: 30000 });
        if (!Array.isArray(rows) || !rows.length) throw new Error(`Holidays: unexpected Nager.Date answer for ${y}`);
        holidays.push(...rows.map(parseHoliday).filter(Boolean));
    }
    // Every nation has at least Christmas and New Year's Day each year
    for (const n of ALL) if (holidays.filter(h => h.nations.includes(n)).length < 4) throw new Error(`Holidays: too few for ${n}`);
    holidays.sort((a, b) => a.date.localeCompare(b.date));
    return {
        updatedAt: new Date().toISOString(),
        source: SOURCE,
        // A fixed calendar: as current as the fetch
        sourceTime: new Date().toISOString(),
        holidays
    };
}

module.exports = { fetchHolidays, SOURCE };
