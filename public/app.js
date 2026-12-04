// UK Now: front end. Loads the hourly data files and draws the county map, dots and county panel.
(function () {
    'use strict';

    const LAYERS = ['weather', 'airquality', 'earthquakes', 'webcams', 'aurora', 'rates', 'holidays', 'warnings', 'floods', 'electricity'];
    const NATIONS = ['England', 'Scotland', 'Wales', 'Northern Ireland'];
    const data = {};
    let status = null;
    let counties = null;    // GeoJSON features
    let countyLayer = null;
    let selected = null;    // county id
    let view = 'temperature';
    // Night first, so it's drawn under the dots
    const overlays = { night: true, warnings: true, floods: true, quakes: false, webcams: false };
    const overlayLayers = {};

    // ---------- Helpers ----------

    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = n => n == null ? '–' : Number(n).toLocaleString('en-GB');
    const props = id => counties?.find(f => f.properties.id === id)?.properties;
    const nameOf = id => props(id)?.name || id;
    const hoursOld = iso => (Date.now() - new Date(iso).getTime()) / 3600000;

    function ago(iso) {
        const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
        if (!Number.isFinite(mins)) return '';
        if (mins < 1) return 'just now';
        if (mins < 60) return `${mins} min ago`;
        const hours = Math.round(mins / 60);
        return hours < 48 ? `${hours} hr ago` : `${Math.round(hours / 24)} days ago`;
    }

    /** A time in the reader's own time zone: "21:15 today", "yesterday 21:15", "Thu 5 Nov, 21:15". */
    function clock(iso) {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return '';
        const day = x => x.toLocaleDateString('en-CA');
        const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        if (day(d) === day(new Date())) return `${time} today`;
        if (day(d) === day(new Date(Date.now() - 86400000))) return `yesterday ${time}`;
        const sameYear = d.getFullYear() === new Date().getFullYear();
        return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })}, ${time}`;
    }

    /** A time in the UK (Europe/London), e.g. "07:47". */
    const ukTime = iso => {
        const d = new Date(iso);
        return Number.isNaN(d.getTime()) ? '–' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
    };
    const ukDate = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    const dayLabel = date => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

    /** Interpolate between colour stops: stops = [[value, '#rrggbb'], ...] */
    function ramp(stops, value) {
        if (value == null || Number.isNaN(value)) return null;
        if (value <= stops[0][0]) return stops[0][1];
        for (let i = 1; i < stops.length; i++) {
            if (value <= stops[i][0]) {
                const [v0, c0] = stops[i - 1];
                const [v1, c1] = stops[i];
                const t = (value - v0) / (v1 - v0);
                const a = c0.match(/\w\w/g).map(h => parseInt(h, 16));
                const b = c1.match(/\w\w/g).map(h => parseInt(h, 16));
                return '#' + a.map((x, k) => Math.round(x + (b[k] - x) * t).toString(16).padStart(2, '0')).join('');
            }
        }
        return stops[stops.length - 1][1];
    }

    // WMO weather codes (Open-Meteo) in plain words
    const WEATHER = {
        0: 'Clear', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Cloudy', 45: 'Fog', 48: 'Freezing fog',
        51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
        61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
        71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
        80: 'Light showers', 81: 'Showers', 82: 'Heavy showers', 85: 'Snow showers', 86: 'Heavy snow showers',
        95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Thunderstorm with hail'
    };
    const weatherText = code => WEATHER[code] || 'Weather not known';

    // US AQI bands
    const AQI_BANDS = [[50, 'Good'], [100, 'Moderate'], [150, 'Unhealthy for sensitive groups'], [200, 'Unhealthy'], [300, 'Very unhealthy'], [Infinity, 'Hazardous']];
    const aqiText = v => v == null ? 'No reading' : AQI_BANDS.find(([max]) => v <= max)[1];

    // UV index bands (World Health Organization)
    const UV_BANDS = [[3, 'Low'], [6, 'Moderate'], [8, 'High'], [11, 'Very high'], [Infinity, 'Extreme']];
    const uvText = v => UV_BANDS.find(([below]) => Math.round(v) < below)[1];

    /** A nation's bank holidays from today on, soonest first. */
    const holidaysFor = nation => (data.holidays?.holidays || []).filter(h => h.nations.includes(nation) && h.date >= ukDate());

    /** Hours of daylight today at the county's point. */
    function daylightHours(id) {
        const today = W(id)?.daily?.[0];
        if (!today?.sunrise || !today?.sunset) return null;
        const length = Sky.dayLength(today.sunrise, today.sunset);
        return length ? length.minutes / 60 : null;
    }
    const hoursText = v => `${Math.floor(v)} hr ${Math.round((v % 1) * 60)} min`;

    // ---------- Views: what colours the counties ----------

    const W = id => data.weather?.counties?.[id];

    const WARN_COLOURS = { yellow: '#f5d90a', amber: '#f28c1f', red: '#d7263d' };
    const NOT_COVERED = '#e9ece9';
    const isEngland = id => props(id)?.nation === 'England';
    const floodCount = id => { const c = data.floods?.counties?.[id]; return c ? c.severe + c.warning + c.alert : 0; };
    const floodWorst = id => { const c = data.floods?.counties?.[id]; return !c ? null : c.severe ? 'severe' : c.warning ? 'warning' : 'alert'; };
    const elecRegion = id => data.electricity?.regions?.[data.electricity?.counties?.[id]];

    const VIEWS = {
        warnings: {
            label: 'Warnings', title: 'Met Office weather warnings now and coming',
            value: id => data.warnings ? (data.warnings.counties?.[id] || 'none') : null,
            colour: v => v == null ? '#d6dbd8' : WARN_COLOURS[v] || '#dfeee6',
            legend: () => `<div class="legend-title">Met Office weather warnings ${helpFor('warnings')}</div>
                ${[['#dfeee6', 'No warning'], [WARN_COLOURS.yellow, 'Yellow'], [WARN_COLOURS.amber, 'Amber'], [WARN_COLOURS.red, 'Red']].map(([c, t]) =>
                    `<div class="legend-row"><span class="legend-swatch" style="background:${c}"></span>${t}</div>`).join('')}`,
            describe: v => v == null ? 'No data' : v === 'none' ? 'No weather warning' : `${v[0].toUpperCase()}${v.slice(1)} warning`
        },
        floods: {
            label: 'Floods', title: 'Flood alerts and warnings in force (England)',
            value: id => !data.floods ? null : isEngland(id) ? floodCount(id) : undefined,
            colour: v => v === undefined ? NOT_COVERED : v == null ? '#d6dbd8' : v === 0 ? '#dfeee6' : ramp([[1, '#bcd9ee'], [3, '#5b9bd5'], [8, '#1f4e8c'], [20, '#14274e']], v),
            legend: () => `<div class="legend-title">Flood alerts and warnings in force ${helpFor('floods')}</div>
                ${[['#dfeee6', 'None'], ['#bcd9ee', '1'], ['#5b9bd5', '3'], ['#1f4e8c', '8 or more'], [NOT_COVERED, 'Not covered (outside England)']].map(([c, t]) =>
                    `<div class="legend-row"><span class="legend-swatch" style="background:${c}"></span>${t}</div>`).join('')}`,
            describe: v => v === undefined ? 'Not covered (England only)' : v == null ? 'No data' : v === 0 ? 'No flood alerts or warnings' : `${v} flood alert${v === 1 ? '' : 's'} or warning${v === 1 ? '' : 's'}`
        },
        clean: {
            label: 'Clean power', title: 'Carbon intensity of electricity now (g CO₂ per kWh)',
            value: id => props(id)?.nation === 'Northern Ireland' ? undefined : elecRegion(id)?.intensity,
            colour: v => v === undefined ? NOT_COVERED : v == null ? '#d6dbd8' : ramp([[0, '#1b7f4f'], [60, '#7cc47a'], [140, '#d9d36b'], [220, '#e0a35b'], [320, '#a9714b'], [420, '#5b3a29']], v),
            ramp: [['1b7f4f', '7cc47a', 'd9d36b', 'e0a35b', 'a9714b', '5b3a29'], ['0 g', '420+ g']],
            describe: v => v === undefined ? 'Not covered (separate all-island grid)' : v == null ? 'No figure' : `${v} g CO₂ per kWh`
        },
        temperature: {
            label: 'Temperature', title: 'Temperature now',
            value: id => W(id)?.temp,
            stops: [[-10, '313695'], [-3, '4575b4'], [2, '74add1'], [7, 'c6e3ee'], [12, 'fee090'], [18, 'fdae61'], [25, 'f46d43'], [32, 'a50026']],
            ends: ['−10°C', '32°C'],
            describe: v => v == null ? 'No reading' : `${v.toFixed(1)}°C`
        },
        feels: {
            label: 'Feels like', title: 'Feels like now, with wind chill',
            value: id => W(id)?.feels,
            stops: [[-15, '313695'], [-6, '4575b4'], [0, '74add1'], [6, 'c6e3ee'], [12, 'fee090'], [18, 'fdae61'], [25, 'f46d43'], [32, 'a50026']],
            ends: ['−15°C', '32°C'],
            describe: v => v == null ? 'No reading' : `Feels like ${v.toFixed(0)}°C`
        },
        rain: {
            label: 'Rain today', title: 'Rain forecast for today',
            value: id => W(id)?.daily?.[0]?.rain,
            stops: [[0, 'f4f1e8'], [1, 'c9e0ef'], [5, '7fb3d5'], [10, '3a7fb8'], [20, '1f4e8c'], [40, '3b1d6b']],
            ends: ['Dry', '40+ mm'],
            describe: v => v == null ? 'No forecast' : v < 0.1 ? 'Dry' : `${v.toFixed(1)} mm`
        },
        wind: {
            label: 'Wind', title: 'Wind speed now',
            value: id => W(id)?.wind,
            stops: [[0, 'eef4f2'], [10, 'b9dccf'], [20, '6fbf9f'], [35, '2a8f7a'], [50, '1c5c78'], [70, '4b1d6b']],
            ends: ['Calm', '70+ km/h'],
            describe: v => v == null ? 'No reading' : `${v.toFixed(0)} km/h`
        },
        humidity: {
            label: 'Humidity', title: 'Humidity now',
            value: id => W(id)?.humidity,
            stops: [[40, 'c8a46a'], [55, 'e8dcb5'], [70, 'cfe3e0'], [85, '7fb8c9'], [100, '2c6f94']],
            ends: ['40%', '100%'],
            describe: v => v == null ? 'No reading' : `${v}% humidity`
        },
        air: {
            label: 'Air quality', title: 'Air quality index (US AQI), model estimate',
            value: id => data.airquality?.counties?.[id]?.aqi,
            stops: [[0, '1f8a5b'], [50, '9ccc65'], [100, 'f2c418'], [150, 'ef8a1f'], [200, 'd7263d'], [300, '7e2a8c']],
            ends: ['Good', 'Hazardous'],
            describe: v => v == null ? 'No reading' : `AQI ${v}: ${aqiText(v)}`
        },
        daylength: {
            label: 'Day length', title: 'Hours of daylight today',
            value: daylightHours,
            stops: [[6, '1b2a4e'], [8, '41629b'], [11, '9db8d9'], [13, 'f2e6a7'], [16, 'f5c542'], [19, 'e08a1e']],
            ends: ['6 hours', '19 hours'],
            describe: v => v == null ? 'No reading' : `${hoursText(v)} of daylight`
        }
    };

    // ---------- Northern Lights ----------

    // The north geomagnetic pole (IGRF dipole, 2025). Aurora reach depends on distance from it, not the geographic pole.
    const GEO_POLE = { lat: 80.8, lon: -72.7 };
    function magneticLatitude(lat, lon) {
        const r = Math.PI / 180;
        const s = Math.sin(lat * r) * Math.sin(GEO_POLE.lat * r) + Math.cos(lat * r) * Math.cos(GEO_POLE.lat * r) * Math.cos((lon - GEO_POLE.lon) * r);
        return Math.asin(Math.max(-1, Math.min(1, s))) / r;
    }
    /** Roughly the Kp at which the lights reach the horizon from a place (a rule of thumb, tuned to Ireland's ~Kp 6). */
    const kpNeeded = mlat => Math.max(0, (66 - Math.abs(mlat)) / 2 + 1);
    const kpText = v => `Kp ${Number(v).toFixed(1).replace(/\.0$/, '')}`;
    function auroraChance(kp, need) {
        if (kp >= need + 1) return { level: 'good', text: 'Good chance on a clear, dark night' };
        if (kp >= need) return { level: 'possible', text: 'Possible, low on the northern horizon' };
        if (kp >= need - 1) return { level: 'low', text: 'Unlikely to the eye; a camera might catch it' };
        return { level: 'none', text: 'Unlikely' };
    }
    /** The furthest-south county where the lights might be seen by eye in the next 24 hours. */
    const southmostAurora = () => ranked(id => ['good', 'possible'].includes(auroraFor(id)?.level) ? -props(id).lat : null)[0]?.[0] || null;
    const auroraFor = id => {
        const p = props(id), au = data.aurora;
        if (!p || !au) return null;
        const need = kpNeeded(magneticLatitude(p.lat, p.lon));
        return { need, ...auroraChance(au.kpMax, need) };
    };

    // The ECB's rate is for a working day: show the day, not a time
    const ecbDay = date => date ? dayLabel(date) : 'date unknown';
    const money = v => v == null ? '–' : v >= 100 ? fmt(Math.round(v)) : v.toFixed(v >= 10 ? 2 : 4);
    const CURRENCY = { EUR: ['€', 'euro'], USD: ['$', 'US dollars'], JPY: ['¥', 'Japanese yen'], CHF: ['', 'Swiss francs'], CAD: ['C$', 'Canadian dollars'], AUD: ['A$', 'Australian dollars'], CNY: ['', 'Chinese yuan'], INR: ['₹', 'Indian rupees'] };

    function colourFor(id) {
        const v = VIEWS[view];
        const raw = v.value(id);
        if (v.colour) return v.colour(raw);
        const value = v.transform ? v.transform(raw) : raw;
        return value == null ? '#d6dbd8' : ramp(v.stops.map(([s, c]) => [s, '#' + c]), value);
    }

    // ---------- Electricity ----------

    const MIX_PARTS = [['gas', 'Gas', '#e07b39'], ['coal', 'Coal', '#3f3f46'], ['biomass', 'Biomass', '#2ca02c'], ['imports', 'Imports', '#8c8c8c'], ['other', 'Other', '#b8b8b8'],
        ['nuclear', 'Nuclear', '#9467bd'], ['hydro', 'Hydro', '#1f77b4'], ['wind', 'Wind', '#17becf'], ['solar', 'Solar', '#f2c418']];
    const INDEX_PILL = { 'very low': 'down', low: 'down', moderate: 'warn', high: 'bad', 'very high': 'bad' };
    /** The cleanest half hour in the next 24 hours, for Great Britain. */
    function cleanestSlot() {
        const f = (data.electricity?.forecast || []).filter(([t]) => Date.parse(t) >= Date.now() - 1800000);
        return f.length ? f.reduce((best, x) => (x[1] < best[1] ? x : best)) : null;
    }
    function mixBar(mix) {
        const parts = MIX_PARTS.map(([key, label, colour]) => [label, colour, mix[key] || 0]).filter(([, , v]) => v > 0);
        const total = parts.reduce((t, [, , v]) => t + v, 0) || 1;
        return `<div class="mixbar" role="img" aria-label="${esc(parts.map(([l, , v]) => `${l} ${v}%`).join(', '))}">${parts.map(([l, c, v]) => `<span style="width:${(100 * v / total).toFixed(2)}%;background:${c}" title="${esc(`${l} ${v}%`)}"></span>`).join('')}</div>
            <ul class="mixkey">${parts.filter(([, , v]) => v >= 1).sort((a, b) => b[2] - a[2]).map(([l, c, v]) => `<li><i style="background:${c}"></i>${esc(l)} ${esc(Math.round(v))}%</li>`).join('')}</ul>`;
    }

    // ---------- Dots ----------

    const quakeColour = q => hoursOld(q.time) < 24 * 7 ? '#d7263d' : hoursOld(q.time) < 24 * 60 ? '#f59e0b' : '#a8a29e';
    const camOld = w => !w.updated || hoursOld(w.updated) > 24;
    const windyLink = w => /^https:\/\/(www\.)?windy\.com\/webcams\/\d+$/.test(w.url || '') ? w.url : null;
    const playerLink = w => /^https:\/\/webcams\.windy\.com\/webcams\/public\/embed\/player\/\d+\/day$/.test(w.player || '') ? w.player : null;

    const camAge = w => w.updated
        ? `<span class="popup-meta${camOld(w) ? ' old' : ''}">${camOld(w) ? '⚠ ' : ''}Picture updated ${esc(ago(w.updated))}</span>`
        : '<span class="popup-meta old">⚠ Picture update time unknown</span>';
    const camBlock = w => playerLink(w)
        ? `<div class="cam"><button type="button" class="cam-toggle" data-cam="${esc(w.id)}" aria-expanded="false">Show camera ▾</button><div class="cam-box"></div></div>`
        : '';
    const quakeLine = q => `Magnitude ${esc(q.mag)} · ${esc(q.depth ?? '?')} km deep`;

    // The night side of the Earth, worked out from the clock (sky.js) and moved every few minutes
    const nightShape = () => L.polygon(Sky.nightPolygon(new Date()), { stroke: false, fillColor: '#0b1530', fillOpacity: 0.22, interactive: false });

    const FLOOD_COLOURS = { severe: '#7a0019', warning: '#d7263d', alert: '#f59e0b' };
    const FLOOD_NAMES = { severe: 'Severe flood warning', warning: 'Flood warning', alert: 'Flood alert' };
    const govLink = u => /^https:\/\/check-for-flooding\.service\.gov\.uk\//.test(u || '') ? u : null;
    const warnWhen = w => `${w.onset && Date.parse(w.onset) > Date.now() ? `From ${clock(w.onset)} to` : 'Until'} ${clock(w.expires)}`;

    const OVERLAYS = {
        night: {
            label: 'Night', colour: '#2b3a67', name: 'Night',
            build: () => L.layerGroup([nightShape()])
        },
        warnings: {
            label: 'Warning areas', colour: WARN_COLOURS.amber, name: 'Weather warning',
            // Outlines only (not clickable), so the counties under them can still be clicked
            build: () => L.layerGroup((data.warnings?.warnings || []).slice().reverse().map(w => L.polygon(w.outline.map(r => r.map(([x, y]) => [y, x])), {
                color: WARN_COLOURS[w.level], weight: 2.5, dashArray: w.onset && Date.parse(w.onset) > Date.now() ? '6 5' : null, fill: false, interactive: false
            })))
        },
        floods: {
            label: 'Flood warnings', colour: '#2f6fd6', name: 'Flood',
            build: () => L.layerGroup((data.floods?.floods || []).filter(f => f.lat != null).map(f => L.circleMarker([f.lat, f.lon], {
                radius: f.level === 'alert' ? 5 : 7, weight: 1.5, color: '#fff', fillColor: FLOOD_COLOURS[f.level], fillOpacity: 0.95
            }).bindPopup(`<strong>${esc(f.area)}</strong><br>${esc(FLOOD_NAMES[f.level])}${f.river ? ` · ${esc(f.river)}` : ''}<br>
                <span class="popup-meta">Updated ${esc(clock(f.changed))}</span><br>
                ${govLink(f.url) ? `<a href="${esc(f.url)}" target="_blank" rel="noopener">Details on GOV.UK ↗</a>` : ''}`)))
        },
        quakes: {
            label: 'Earthquakes', colour: '#d7263d', name: 'Earthquake',
            build: () => L.layerGroup((data.earthquakes?.quakes || []).map(q => L.circleMarker([q.lat, q.lon], {
                radius: 3 + Math.max(0, q.mag - 1) * 2.5, weight: 1, color: '#fff', fillColor: quakeColour(q), fillOpacity: 0.85
            }).bindPopup(`<strong>${esc(q.place || 'Earthquake')}</strong><br>${quakeLine(q)}<br>
                <span class="popup-meta">${esc(clock(q.time))} (${esc(ago(q.time))})</span><br>
                ${q.url ? `<a href="${esc(q.url)}" target="_blank" rel="noopener">Details on usgs.gov ↗</a>` : ''}`)))
        },
        webcams: {
            label: 'Webcams', colour: '#be185d', name: 'Webcam',
            build: () => L.layerGroup((data.webcams?.webcams || []).map(w => L.circleMarker([w.lat, w.lon], {
                radius: 5, weight: 1.5, color: '#fff', fillColor: camOld(w) ? '#e3a6c4' : '#be185d', fillOpacity: 0.95
            }).bindPopup(`<strong>${esc(w.name)}</strong>${w.place ? ` <span class="popup-meta">${esc(w.place)}</span>` : ''}<br>
                ${camAge(w)}<br>
                ${camBlock(w)}
                ${windyLink(w) ? `<a href="${esc(windyLink(w))}" target="_blank" rel="noopener">Watch on Windy.com ↗</a><br>` : ''}
                <span class="popup-meta">Webcams provided by <a href="https://www.windy.com/" target="_blank" rel="noopener">Windy.com</a></span>`)))
        }
    };

    // What each dot colour means: [colour, label]
    const DOT_KEYS = {
        night: [['#0b1530', 'Shaded: where it’s night now']],
        warnings: [[WARN_COLOURS.yellow, 'Yellow warning area'], [WARN_COLOURS.amber, 'Amber'], [WARN_COLOURS.red, 'Red'], ['#bbb', 'Dashed: starts later']],
        floods: [[FLOOD_COLOURS.alert, 'Flood alert'], [FLOOD_COLOURS.warning, 'Flood warning'], [FLOOD_COLOURS.severe, 'Severe flood warning']],
        quakes: [['#d7263d', 'Last 7 days'], ['#f59e0b', 'Last 2 months'], ['#a8a29e', 'Earlier this year'], ['#bbb', 'Bigger circle = bigger quake']],
        webcams: [['#be185d', 'Webcam (opens on Windy.com)'], ['#e3a6c4', 'Picture not updated for over a day']]
    };

    // ---------- Map ----------

    // Touch screens: one finger scrolls the page, two fingers move the map. Mouse: the wheel zooms once the map is clicked.
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const HOME = [[49.9, -8.2], [60.9, 1.8]];
    const map = L.map('map', {
        preferCanvas: true, zoomSnap: 0.25, minZoom: window.innerWidth < 560 ? 3.5 : 4.5, maxZoom: 12,
        scrollWheelZoom: false, dragging: !coarse, tap: false,
        maxBounds: [[47, -16], [63.5, 8]], maxBoundsViscosity: 0.8
    }).fitBounds(HOME);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);
    const mapEl = document.getElementById('map');

    // Popups keep clear of the zoom buttons; on phones they fit beside them
    const POPUP = { maxWidth: Math.min(320, window.innerWidth - 150), autoPanPaddingTopLeft: L.point(56, 12), autoPanPaddingBottomRight: L.point(12, 12) };
    const HIT_SLOP = coarse ? 14 : 7;

    function styleCounty(feature) {
        const id = feature.properties.id;
        return { fillColor: colourFor(id), fillOpacity: 0.62, color: id === selected ? '#14211c' : '#ffffff', weight: id === selected ? 2.5 : 0.8 };
    }

    function restyle() {
        countyLayer?.setStyle(styleCounty);
        if (selected) countyLayer?.eachLayer(l => { if (l.feature.properties.id === selected) l.bringToFront(); });
        Object.values(overlayLayers).forEach(g => g.eachLayer?.(m => m.bringToFront?.()));
    }

    function drawCounties() {
        countyLayer = L.geoJSON({ type: 'FeatureCollection', features: counties }, {
            style: styleCounty,
            onEachFeature: (feature, layer) => {
                const id = feature.properties.id;
                layer.bindTooltip(() => `${esc(feature.properties.name)}<br><span class="popup-meta">${esc(VIEWS[view].describe(VIEWS[view].value(id)))}</span>`,
                    { sticky: true, className: 'county-tip', direction: 'top', offset: [0, -6] });
                layer.on({
                    mouseover: e => e.target.setStyle({ weight: 2, color: '#14211c' }),
                    mouseout: () => restyle(),
                    click: e => mapClick(e, id)
                });
            },
            bubblingMouseEvents: false
        }).addTo(map);
    }

    /** Every visible dot near a screen point, nearest first. */
    function pointsNear(containerPoint) {
        const found = [];
        for (const [name, group] of Object.entries(overlayLayers)) {
            if (!overlays[name] || !map.hasLayer(group)) continue;
            group.eachLayer(m => {
                if (!m.info) return;
                const d = map.latLngToContainerPoint(m.getLatLng()).distanceTo(containerPoint);
                if (d <= m.getRadius() + HIT_SLOP) found.push({ m, d });
            });
        }
        return found.sort((a, b) => a.d - b.d);
    }

    const openPoint = m => L.popup(POPUP).setLatLng(m.getLatLng()).setContent(m.info.html).openOn(map);
    let pickList = [];

    /** One dot: open it. Several: a short list to choose from. None: the county underneath (if any). */
    function mapClick(e, countyId) {
        const near = pointsNear(e.containerPoint);
        if (near.length === 1) return openPoint(near[0].m);
        if (near.length > 1) {
            pickList = near.slice(0, 8).map(n => n.m);
            L.popup(POPUP).setLatLng(e.latlng).setContent(`<div class="pick-title">${near.length} here, choose one</div>
                <ul class="pick-list">${pickList.map((m, i) => `<li><button type="button" data-pick="${i}">
                    <span class="dot" style="background:${m.info.colour}"></span><strong>${esc(m.info.title)}</strong>
                    <span class="popup-meta">${esc(m.info.type)}</span></button></li>`).join('')}</ul>
                ${near.length > 8 ? `<p class="popup-meta">and ${near.length - 8} more. Zoom in to separate them.</p>` : ''}`).openOn(map);
            return;
        }
        if (countyId) selectCounty(countyId, { from: 'map' });
    }
    map.on('click', e => mapClick(e, null));
    map.on('popupopen', e => {
        e.popup.getElement()?.addEventListener('click', ev => {
            const b = ev.target.closest('[data-pick]');
            if (b && pickList[b.dataset.pick]) openPoint(pickList[b.dataset.pick]);
            const cam = ev.target.closest('[data-cam]');
            if (cam) {
                // Keep this click to the popup: on the map it would close the popup, and the page would toggle it again
                ev.stopPropagation();
                toggleCam(cam, e.popup);
            }
        });
    });

    /** Route each dot's own clicks through mapClick, keeping its popup HTML, title and colour for the pick list. */
    function wireDots(group, label, fallbackColour) {
        group.eachLayer(m => {
            const popup = m.getPopup?.();
            if (!popup) return;
            const html = popup.getContent();
            m.unbindPopup();
            const strong = (String(html).match(/<strong>([\s\S]*?)<\/strong>/) || [])[1];
            const title = strong ? new DOMParser().parseFromString(strong, 'text/html').body.textContent.trim() : label;
            m.info = { html, title, type: label, colour: m.options.fillColor || fallbackColour };
            m.options.bubblingMouseEvents = false;
            m.on('click', ev => mapClick(ev, null));
        });
    }

    function drawOverlays() {
        for (const [name, def] of Object.entries(OVERLAYS)) {
            overlayLayers[name]?.remove();
            overlayLayers[name] = def.build();
            wireDots(overlayLayers[name], def.name, def.colour);
            if (overlays[name]) overlayLayers[name].addTo(map);
        }
    }

    /** Open or close a camera's Windy player under its button. */
    function toggleCam(button, popup) {
        // Leaflet rebuilds a popup from its HTML text on update(), which would throw the player away;
        // swap the text for a live element first, so update() only re-measures it
        if (popup && typeof popup.getContent() === 'string') {
            const node = document.createElement('div');
            node.innerHTML = popup.getContent();
            popup.setContent(node);
            button = node.querySelector(`[data-cam="${CSS.escape(button.dataset.cam)}"]`);
            if (!button) return;
        }
        const box = button.parentElement.querySelector('.cam-box');
        const open = button.getAttribute('aria-expanded') === 'true';
        if (open) {
            box.innerHTML = '';
        } else {
            const w = (data.webcams?.webcams || []).find(x => String(x.id) === button.dataset.cam);
            const src = w && playerLink(w);
            if (!src) return;
            const width = popup ? `width:${Math.max(200, POPUP.maxWidth - 50)}px` : '';
            box.innerHTML = `<iframe src="${esc(src)}" title="${esc(`Webcam: ${w.name}`)}" style="${width}" loading="lazy" allowfullscreen
                sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"></iframe>`;
        }
        button.setAttribute('aria-expanded', String(!open));
        button.textContent = open ? 'Show camera ▾' : 'Hide camera ▴';
        popup?.update();
    }

    // Map buttons: back to the whole UK
    const MapButtons = L.Control.extend({
        options: { position: 'topleft' },
        onAdd() {
            const box = L.DomUtil.create('div', 'leaflet-bar map-buttons');
            box.innerHTML = '<a href="#" role="button" data-map="reset" title="Show the whole UK" aria-label="Show the whole UK">⟲</a>';
            L.DomEvent.disableClickPropagation(box);
            L.DomEvent.on(box, 'click', e => { if (e.target.closest('[data-map]')) { e.preventDefault(); selectCounty(null); resetView(); } });
            return box;
        }
    });
    new MapButtons().addTo(map);
    setInterval(() => overlayLayers.night?.eachLayer(l => l.setLatLngs(Sky.nightPolygon(new Date()))), 5 * 60000);
    const resetView = () => map.flyToBounds(HOME, { duration: 0.6 });

    // Scroll-wheel zoom only after the map is clicked
    map.on('click', () => map.scrollWheelZoom.enable());
    mapEl.addEventListener('mouseleave', () => map.scrollWheelZoom.disable());

    // On phones the panel sits below the map: after tapping a county, offer to go there
    const viewBtn = L.DomUtil.create('button', 'map-view-county', mapEl);
    viewBtn.type = 'button';
    viewBtn.addEventListener('click', () => {
        viewBtn.classList.remove('show');
        document.getElementById('panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    L.DomEvent.disableClickPropagation(viewBtn);

    function zoomToCounty(id) {
        countyLayer?.eachLayer(l => {
            if (l.feature.properties.id === id) map.flyToBounds(l.getBounds(), { padding: [24, 24], duration: 0.6, maxZoom: 10 });
        });
    }

    // ---------- Controls and legend ----------

    function renderControls() {
        document.getElementById('views').innerHTML = Object.entries(VIEWS).map(([key, v]) =>
            `<button class="chip" role="radio" aria-checked="${key === view}" data-view="${key}">${esc(v.label)}</button>`).join('');
        document.getElementById('overlays').innerHTML = Object.entries(OVERLAYS).map(([key, o]) =>
            `<button class="chip" aria-pressed="${overlays[key]}" data-overlay="${key}"><span class="dot" style="background:${o.colour}"></span>${esc(o.label)}</button>`).join('');
    }

    let legendOpen = null;
    function renderLegend() {
        const v = VIEWS[view];
        let html;
        if (v.legend) html = v.legend();
        else {
            const colours = v.ramp ? v.ramp[0] : v.stops.map(([, c]) => c);
            const ends = v.ramp ? v.ramp[1] : v.ends;
            const gradient = colours.map((c, i) => `#${c} ${Math.round(100 * i / (colours.length - 1))}%`).join(', ');
            html = `<div class="legend-title">${esc(v.title)} ${helpFor(VIEW_HELP[view])}</div>
                <div class="legend-ramp" style="background:linear-gradient(90deg, ${gradient})"></div>
                <div class="legend-ends"><span>${esc(ends[0])}</span><span>${esc(ends[1])}</span></div>
                ${v === VIEWS.clean ? `<div class="legend-row"><span class="legend-swatch" style="background:${NOT_COVERED}"></span>Northern Ireland: not covered</div>` : ''}`;
        }
        const keys = Object.entries(DOT_KEYS).filter(([name]) => overlays[name]);
        if (keys.length) {
            html += `<details class="legend-dots"${keys.length <= 2 ? ' open' : ''}><summary>Dots on the map</summary>${keys.map(([name, rows]) => `
                <div class="legend-sub">${esc(OVERLAYS[name].label)}</div>
                ${rows.map(([colour, text]) => `<div class="legend-row"><span class="legend-dot" style="background:${colour}"></span>${esc(text)}</div>`).join('')}`).join('')}</details>`;
        }
        if (legendOpen === null) legendOpen = !window.matchMedia('(max-width: 560px)').matches;
        const el = document.getElementById('legend');
        el.innerHTML = `<details class="legend-box"${legendOpen ? ' open' : ''}><summary>Key</summary>${html}</details>`;
        el.querySelector('.legend-box').addEventListener('toggle', e => { legendOpen = e.target.open; });
    }

    document.addEventListener('click', e => {
        const v = e.target.closest('[data-view]');
        if (v) { view = v.dataset.view; renderControls(); renderLegend(); restyle(); updateHash(); }
        const o = e.target.closest('[data-overlay]');
        if (o) {
            const key = o.dataset.overlay;
            overlays[key] = !overlays[key];
            overlays[key] ? overlayLayers[key].addTo(map) : overlayLayers[key].remove();
            renderControls(); renderLegend(); updateHash();
        }
        const cam = e.target.closest('[data-cam]');
        if (cam && !cam.closest('.leaflet-popup')) toggleCam(cam, null);
        if (e.target.closest('[data-cards]')) {
            const open = document.getElementById('national').classList.contains('collapsed');
            try { localStorage.setItem('cards-expanded', open ? '1' : '0'); } catch { /* private mode */ }
            renderNational();
            setTimeout(() => map.invalidateSize(), 50);
        }
        const c = e.target.closest('[data-county]');
        if (c) { e.preventDefault(); selectCounty(c.dataset.county, { zoom: true, from: 'panel' }); }
        if (e.target.closest('[data-back]')) { e.preventDefault(); selectCounty(null); resetView(); }
    });

    // Shareable links: #county=kent&view=air&show=quakes
    function updateHash() {
        const params = new URLSearchParams();
        if (selected) params.set('county', selected);
        if (view !== 'temperature') params.set('view', view);
        params.set('show', Object.keys(overlays).filter(k => overlays[k]).join(','));
        history.replaceState(null, '', '#' + params.toString());
    }

    function readHash() {
        const params = new URLSearchParams(location.hash.slice(1));
        if (params.get('view') && VIEWS[params.get('view')]) view = params.get('view');
        if (params.has('show')) {
            const show = params.get('show').split(',');
            Object.keys(overlays).forEach(k => { overlays[k] = show.includes(k); });
        }
        return params.get('county');
    }

    // ---------- Summary cards ----------

    /** Counties with a value, sorted (highest first unless asc) */
    function ranked(value, asc = false) {
        return (counties || []).map(f => [f.properties.id, value(f.properties.id)]).filter(([, v]) => v != null)
            .sort((a, b) => asc ? a[1] - b[1] : b[1] - a[1]);
    }

    function renderNational() {
        const at = (iso, maxHours, prefix = 'Data from') => iso ? { text: `${prefix} ${clock(iso)}`, old: hoursOld(iso) > maxHours } : null;
        const wx = data.weather;
        const cards = [];
        const ws = data.warnings?.warnings;
        if (ws) {
            const n = l => ws.filter(w => w.level === l).length;
            const parts = ['red', 'amber', 'yellow'].filter(n).map(l => `${n(l)} ${l}`);
            cards.push(['Weather warnings', ws.length ? fmt(ws.length) : 'None', ws.length ? `${parts.join(', ')}, now or coming` : 'from the Met Office', at(data.warnings.sourceTime, 3, 'Checked')]);
        }
        const fl = data.floods?.floods;
        if (fl) {
            const warn = fl.filter(f => f.level !== 'alert').length;
            cards.push(['Flood warnings', fmt(warn), `and ${fmt(fl.length - warn)} flood alert${fl.length - warn === 1 ? '' : 's'} in England`, at(data.floods.sourceTime, 3, 'Checked')]);
        }
        const el = data.electricity;
        if (el?.gb) {
            const best = cleanestSlot();
            cards.push(['Electricity now', `${el.gb.intensity} g`, `CO₂ per kWh (${el.gb.index})${best ? `, cleanest ${ukTime(best[0])}` : ''}`, at(el.sourceTime, 2, 'Figures for')]);
        }
        const warmest = ranked(id => W(id)?.temp)[0];
        const coldest = ranked(id => W(id)?.temp, true)[0];
        const windiest = ranked(id => W(id)?.gust ?? W(id)?.wind)[0];
        const wettest = ranked(id => W(id)?.daily?.[0]?.rain)[0];
        const worstAir = ranked(id => data.airquality?.counties?.[id]?.aqi)[0];
        if (warmest) cards.push(['Warmest now', `${warmest[1].toFixed(0)}°C`, nameOf(warmest[0]), at(wx.sourceTime, 3), warmest[0]]);
        if (coldest) cards.push(['Coldest now', `${coldest[1].toFixed(0)}°C`, nameOf(coldest[0]), at(wx.sourceTime, 3), coldest[0]]);
        if (windiest) cards.push(['Windiest now', `${windiest[1].toFixed(0)} km/h`, `gusts in ${nameOf(windiest[0])}`, at(wx.sourceTime, 3), windiest[0]]);
        if (wettest) cards.push(['Wettest today', wettest[1] < 0.1 ? 'Dry' : `${wettest[1].toFixed(0)} mm`, wettest[1] < 0.1 ? 'everywhere' : `forecast for ${nameOf(wettest[0])}`, at(wx.sourceTime, 3), wettest[0]]);
        if (worstAir) cards.push(['Worst air now', `AQI ${worstAir[1]}`, `${nameOf(worstAir[0])}: ${aqiText(worstAir[1])}`, at(data.airquality.sourceTime, 6), worstAir[0]]);
        const au = data.aurora;
        const south = southmostAurora();
        if (au) cards.push(['Northern Lights', kpText(au.kpMax), south ? `might be seen as far south as ${nameOf(south)}` : 'unlikely anywhere in the UK', at(au.sourceTime, 6, 'Reading for'), south]);
        const r = data.rates;
        if (r?.perPound?.EUR) cards.push(['Pound', `€${r.perPound.EUR.toFixed(4)}`, `and $${r.perPound.USD.toFixed(4)} to £1 (ECB)`, { text: `Rate for ${ecbDay(r.date)}`, old: hoursOld(r.sourceTime) > 24 * 4 }]);
        if (data.holidays) {
            const next = NATIONS.map(n => [n, holidaysFor(n)[0]]).filter(([, h]) => h);
            const soonest = next.reduce((m, [, h]) => (!m || h.date < m ? h.date : m), null);
            if (soonest) {
                const h = next.find(([, x]) => x.date === soonest)[1];
                const where = h.nations.length === 4 ? 'all of the UK' : h.nations.join(', ');
                cards.push(['Next bank holiday', soonest === ukDate() ? 'Today' : dayLabel(soonest), `${h.name}: ${where}`, null]);
            }
        }
        const quakes = data.earthquakes?.quakes || [];
        if (data.earthquakes) {
            const latest = quakes[0];
            cards.push(['Earthquakes this year', fmt(quakes.length), latest ? `latest M${latest.mag} ${ago(latest.time)}` : 'none recorded by USGS', at(data.earthquakes.sourceTime, 6, 'Feed from')]);
        }
        const longest = ranked(daylightHours)[0], shortest = ranked(daylightHours, true)[0];
        if (longest && shortest) cards.push(['Daylight today', `${hoursText(shortest[1])}`, `in ${nameOf(shortest[0])}, ${hoursText(longest[1])} in ${nameOf(longest[0])}`, null]);
        const moon = Sky.moonPhase(new Date());
        const inDays = n => { const d = Math.max(1, Math.round(n)); return `in about ${d} day${d === 1 ? '' : 's'}`; };
        cards.push(['Moon', `${Math.round(moon.lit * 100)}% lit`, /^(Full|New) moon$/.test(moon.name) ? moon.name
            : moon.waxing ? `${moon.name}, full ${inDays(moon.daysToFull)}` : `${moon.name}, new moon ${inDays(moon.daysToNew)}`, null]);

        const strip = document.getElementById('national');
        let expanded = false;
        try { expanded = localStorage.getItem('cards-expanded') === '1'; } catch { /* private mode */ }
        strip.classList.toggle('collapsed', !expanded);
        strip.innerHTML = cards.map(([label, value, sub, note, county]) =>
            // The ⓘ stays on the same line as the label's last word
            `<div class="stat"><div class="stat-label">${esc(label).replace(/(\S+)$/, '<span class="nw">$1')} ${helpFor(CARD_HELP[label])}</span></div><div class="stat-value">${esc(value)}</div>
            <div class="stat-sub">${county ? esc(sub).replace(esc(nameOf(county)), `<a href="#" data-county="${esc(county)}">${esc(nameOf(county))}</a>`) : esc(sub)}</div>
            ${note ? `<div class="stat-asof${note.old ? ' old' : ''}"${note.old ? ' title="Older than this source is usually updated"' : ''}>${note.old ? '⚠ ' : ''}${esc(note.text)}</div>` : ''}</div>`).join('')
            + (cards.length > 7 ? `<button type="button" class="cards-toggle" data-cards aria-expanded="${expanded}">${expanded ? 'Show fewer ▴' : `Show all ${cards.length} ▾`}</button>` : '');
    }

    // ---------- Info (ⓘ): what each figure means ----------

    /** An ⓘ that shows a small explainer on hover, keyboard focus or tap. rows: a scale, with "Now" marked. */
    function help(title, { intro = '', rows = [], note = '' } = {}) {
        return `<span class="help" tabindex="0" role="button" aria-label="${esc(`About: ${title}`)}">ⓘ
            <span class="help-box" role="tooltip">
                <span class="kp-title">${esc(title)}</span>
                ${intro ? `<span class="help-intro">${esc(intro)}</span>` : ''}
                ${rows.length ? `<span class="kp-guide">${rows.map(r => `
                    <span class="kp-row${r.now ? ' kp-now' : ''}">
                        <span class="kp-num" style="background:${r.colour}">${esc(r.range)}</span>
                        <span><strong>${esc(r.name)}</strong>${r.now ? ' <span class="pill warn">Now</span>' : ''}
                        ${r.text ? `<span class="meta">${esc(r.text)}</span>` : ''}</span>
                    </span>`).join('')}</span>` : ''}
                ${note ? `<span class="help-note">${esc(note)}</span>` : ''}
            </span></span>`;
    }
    /** Mark the row a value falls in: rows carry from (inclusive) and to (exclusive). */
    const placeOn = (rows, value) => rows.map(r => ({ ...r, now: value != null && value >= r.from && value < r.to }));

    const HELP = {
        warnings: () => help('Weather warnings', {
            intro: 'The Met Office’s National Severe Weather Warnings, for rain, wind, snow, ice, fog, thunderstorms and heat, as published through MeteoAlarm.',
            rows: [
                { range: 'Yellow', name: 'Be aware', colour: WARN_COLOURS.yellow, text: 'Some disruption is possible; plan ahead.' },
                { range: 'Amber', name: 'Be prepared', colour: WARN_COLOURS.amber, text: 'Disruption and risk to life and property are likely.' },
                { range: 'Red', name: 'Take action', colour: WARN_COLOURS.red, text: 'Dangerous weather is expected: follow the advice of the emergency services.' }
            ],
            note: 'The map shows warnings in force now and those starting later. A county counts if any part of it is in the warning area.'
        }),
        floods: () => help('Flood alerts and warnings', {
            intro: 'Live from the Environment Agency, for England only. Scotland (SEPA), Wales (Natural Resources Wales) and Northern Ireland have their own services.',
            rows: [
                { range: 'Alert', name: 'Flooding is possible', colour: FLOOD_COLOURS.alert, text: 'Be prepared.' },
                { range: 'Warning', name: 'Flooding is expected', colour: FLOOD_COLOURS.warning, text: 'Act now.' },
                { range: 'Severe', name: 'Danger to life', colour: FLOOD_COLOURS.severe, text: 'Follow the advice of the emergency services.' }
            ]
        }),
        electricity: () => help('Carbon intensity of electricity', {
            intro: 'Grams of CO₂ given off for each kWh of electricity used, for the half hour now, from the Carbon Intensity API (NESO and the University of Oxford). Lower is cleaner: wind, solar, nuclear and hydro give off almost none.',
            rows: [
                { range: '0–40', name: 'Very low', colour: '#1b7f4f', text: 'Mostly wind, nuclear or hydro.' },
                { range: '40–130', name: 'Low', colour: '#7cc47a' },
                { range: '130–210', name: 'Moderate', colour: '#d9d36b' },
                { range: '210–310', name: 'High', colour: '#e0a35b' },
                { range: '310+', name: 'Very high', colour: '#a9714b', text: 'Mostly gas.' }
            ],
            note: 'Figures are for each of 14 regions, which follow the old electricity board areas rather than county lines. Northern Ireland is on the all-island grid and isn’t covered. Running dishwashers and chargers at the cleanest time cuts emissions.'
        }),
        temperature: () => help('Temperature', {
            intro: 'The temperature now from the Open-Meteo weather model, at one point well inside each county (not a weather station).',
            note: 'Hills, coasts and towns can be a few degrees different from the point shown.'
        }),
        feels: () => help('Feels like', {
            intro: 'How cold or warm it feels, taking in wind chill and humidity as well as the air temperature.'
        }),
        rain: () => help('Rain today', {
            intro: 'Total rain (and melted snow) forecast for today, midnight to midnight, by the Open-Meteo model.',
            note: 'About 1 mm is a damp day; 10 mm is a wet one; 25 mm or more is heavy rain.'
        }),
        wind: () => help('Wind', {
            intro: 'The average wind speed 10 metres up right now, from the Open-Meteo model. Gusts can be much stronger.',
            note: 'About 40 km/h is a strong breeze; 75 km/h and over is a gale.'
        }),
        humidity: () => help('Humidity', {
            intro: 'How much water vapour is in the air right now, as a share of the most it could hold at that temperature.',
            note: 'In the UK it is often over 80%, especially at night and in winter.'
        }),
        weather: () => help('Weather now', {
            intro: 'The Open-Meteo weather model at one point well inside the county, updated every hour. "Feels like" adds wind chill and humidity.',
            note: 'Model values for one spot: local conditions, hills and coasts can differ.'
        }),
        aqi: () => {
            const v = selected ? data.airquality?.counties?.[selected]?.aqi : null;
            return help('Air quality index (US AQI)', {
                intro: 'How clean the air is, from fine particles, ozone and other pollutants. Lower is better.',
                rows: placeOn([
                    { from: 0, to: 51, range: '0–50', name: 'Good', colour: '#7fc97f', text: 'Air is clean.' },
                    { from: 51, to: 101, range: '51–100', name: 'Moderate', colour: '#c7e9a0', text: 'Fine for most people; very sensitive people may notice.' },
                    { from: 101, to: 151, range: '101–150', name: 'Unhealthy for sensitive groups', colour: '#f2c418', text: 'People with asthma or heart conditions, children and older people should cut down long outdoor effort.' },
                    { from: 151, to: 201, range: '151–200', name: 'Unhealthy', colour: '#ef8a1f', text: 'Everyone may start to feel effects.' },
                    { from: 201, to: 301, range: '201–300', name: 'Very unhealthy', colour: '#e35d6a', text: 'Health alert: everyone should limit time outdoors.' },
                    { from: 301, to: 9999, range: '301+', name: 'Hazardous', colour: '#b07cc6', text: 'Emergency conditions.' }
                ], v),
                note: 'A model estimate (Copernicus CAMS, via Open-Meteo), not a measuring station. It uses the US scale, not the UK’s 1–10 Daily Air Quality Index.'
            });
        },
        quakes: () => help('Earthquakes', {
            intro: 'Quakes in and around the UK in the last year from the US Geological Survey catalogue. Each step up in magnitude releases about 32 times more energy.',
            rows: [
                { range: 'under 2.5', name: 'Small', colour: '#fde68a', text: 'Rarely felt.' },
                { range: '2.5–3.9', name: 'Minor', colour: '#fcd34d', text: 'Often felt nearby; rarely any damage.' },
                { range: '4–4.9', name: 'Light', colour: '#f59e0b', text: 'Felt widely; minor damage possible.' },
                { range: '5+', name: 'Moderate', colour: '#ef6c3a', text: 'Can damage weak buildings. Rare in the UK.' }
            ],
            note: 'The British Geological Survey records hundreds of smaller UK quakes a year that this list doesn’t include. Quakes up to 40 km off a coast count for that county.'
        }),
        kp: () => {
            const v = data.aurora?.kpNow;
            return help('Kp index: Northern Lights', {
                intro: 'How disturbed the Earth’s magnetic field is, from 0 to 9, measured every 3 hours by NOAA. The higher it is, the further south the lights reach.',
                rows: placeOn([
                    { from: 0, to: 4, range: '0–3', name: 'Quiet', colour: '#c7e9c0', text: 'Lights stay north of the UK, except sometimes Shetland.' },
                    { from: 4, to: 5, range: '4', name: 'Active', colour: '#a1d99b', text: 'Possible from Shetland, Orkney and the far north of Scotland.' },
                    { from: 5, to: 6, range: '5', name: 'Minor storm', colour: '#f2c418', text: 'Northern and central Scotland.' },
                    { from: 6, to: 7, range: '6', name: 'Moderate storm', colour: '#ef8a1f', text: 'Southern Scotland, Northern Ireland, northern England.' },
                    { from: 7, to: 8, range: '7', name: 'Strong storm', colour: '#e35d6a', text: 'Much of England and Wales.' },
                    { from: 8, to: 10, range: '8–9', name: 'Severe storm', colour: '#b07cc6', text: 'Rare: seen right down to the south coast.' }
                ], v),
                note: 'You also need a dark, clear sky away from town lights, looking north. The chance shown for each county is a rough guide.'
            });
        },
        pound: () => help('The pound', {
            intro: 'The European Central Bank’s reference rates, set each working day around 14:15 Central European Time. The page works out what £1 buys from them.',
            note: 'Banks and card providers add their own margin, so you’ll get a little less.'
        }),
        holidays: () => help('Bank holidays', {
            intro: 'Public and bank holidays in each UK nation, from Nager.Date. Some days are off in only one or two nations, such as St Andrew’s Day in Scotland.',
            note: 'When a holiday falls at a weekend, the next weekday is usually off instead.'
        }),
        daylength: () => help('Day length', {
            intro: 'Hours between sunrise and sunset today at each county’s point. Shetland has about 6 hours in December and 19 in June; Cornwall about 8 and 16.'
        }),
        uv: () => help('UV index', {
            intro: 'How strong the sun’s burning rays are right now, from the Open-Meteo model. It’s 0 at night and highest around midday.',
            rows: placeOn([
                { from: 0, to: 2.5, range: '0–2', name: 'Low', colour: '#7fc97f', text: 'Little protection needed for most people.' },
                { from: 2.5, to: 5.5, range: '3–5', name: 'Moderate', colour: '#f2c418', text: 'Shade around midday; sunscreen and a hat.' },
                { from: 5.5, to: 7.5, range: '6–7', name: 'High', colour: '#ef8a1f', text: 'Protection needed; cut down time in the midday sun.' },
                { from: 7.5, to: 10.5, range: '8–10', name: 'Very high', colour: '#e35d6a', text: 'Extra protection: skin burns quickly.' },
                { from: 10.5, to: 99, range: '11+', name: 'Extreme', colour: '#b07cc6', text: 'Avoid the midday sun.' }
            ], selected ? W(selected)?.uv : null),
            note: 'Bands from the World Health Organization.'
        }),
        moon: () => help('Moon', {
            intro: 'How much of the moon’s face is lit by the sun right now, worked out from the date.'
        }),
        webcams: () => help('Webcams', {
            intro: 'The most-watched public webcams in the UK, up to 5 per county, from Windy.com. "Show camera" opens Windy’s player with the latest picture and a timelapse of the day.',
            note: 'A camera whose picture hasn’t changed for a day is marked ⚠: it may be stuck or offline.'
        }),
        temps: () => help('Temperatures', {
            intro: 'The temperature now from the Open-Meteo weather model, at one point well inside each county.'
        })
    };
    const SECTION_HELP = {
        'Weather warnings': 'warnings', 'Flood alerts and warnings': 'floods', 'Floods in England': 'floods', 'Electricity now': 'electricity', 'Cleanest and dirtiest electricity now': 'electricity',
        'Weather now': 'weather', 'Air quality': 'aqi', 'Worst air right now': 'aqi', 'Earthquakes': 'quakes', 'Earthquakes this year': 'quakes',
        'Northern Lights': 'kp', 'The pound': 'pound', 'Webcams': 'webcams', 'Bank holidays': 'holidays', 'Next bank holidays': 'holidays',
        'Warmest counties right now': 'temps', 'Coldest counties right now': 'temps'
    };
    const CARD_HELP = {
        'Weather warnings': 'warnings', 'Flood warnings': 'floods', 'Electricity now': 'electricity',
        'Warmest now': 'temps', 'Coldest now': 'temps', 'Windiest now': 'wind', 'Wettest today': 'rain', 'Worst air now': 'aqi',
        'Northern Lights': 'kp', 'Pound': 'pound', 'Next bank holiday': 'holidays', 'Earthquakes this year': 'quakes', 'Daylight today': 'daylength', 'Moon': 'moon'
    };
    const VIEW_HELP = { warnings: 'warnings', floods: 'floods', clean: 'electricity', temperature: 'temperature', feels: 'feels', rain: 'rain', wind: 'wind', humidity: 'humidity', air: 'aqi', daylength: 'daylength' };
    const helpFor = key => (key && HELP[key] ? HELP[key]() : '');

    // Help boxes are position: fixed so scrolling panels can't clip them; place each beside its ⓘ,
    // kept inside the window (phones pin them across the screen in CSS instead)
    function placeHelp(e) {
        const el = e.target.closest?.('.help');
        if (!el || window.innerWidth <= 560) return;
        const box = el.querySelector('.help-box');
        const icon = el.getBoundingClientRect();
        box.style.visibility = 'hidden';
        box.style.display = 'block';
        const w = box.offsetWidth, h = box.offsetHeight;
        box.style.display = '';
        box.style.visibility = '';
        const left = Math.min(Math.max(8, icon.right - w), window.innerWidth - w - 8);
        const below = icon.bottom + 6;
        box.style.left = `${left}px`;
        box.style.top = `${below + h > window.innerHeight - 8 ? Math.max(8, icon.top - h - 6) : below}px`;
    }
    document.addEventListener('mouseover', placeHelp);
    document.addEventListener('focusin', placeHelp);

    // ---------- Panel ----------

    function section(title, body, link) {
        return `<section class="section"><h3><span>${esc(title)} ${helpFor(SECTION_HELP[title])}</span>${link ? `<a href="${esc(link[1])}" target="_blank" rel="noopener">${esc(link[0])} ↗</a>` : ''}</h3>${body}</section>`;
    }
    const asOf = (text, old = false) => `<p class="asof${old ? ' old' : ''}"${old ? ' title="Older than this source is usually updated"' : ''}>${old ? '⚠ ' : ''}${esc(text)}</p>`;
    const unavailable = '<p class="empty">Not available right now.</p>';
    const countyLink = id => `<a href="#" data-county="${esc(id)}">${esc(nameOf(id))}</a>`;
    const dayName = date => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
    const quakeItem = q => `<li>${q.url ? `<a href="${esc(q.url)}" target="_blank" rel="noopener">M${esc(q.mag)}</a>` : `M${esc(q.mag)}`} ${esc(q.place)}
        <span class="meta">${esc(clock(q.time))}${q.county && !selected ? ` · ${countyLink(q.county)}` : ''}</span></li>`;
    const quakesAsOf = () => asOf(`USGS catalogue from ${clock(data.earthquakes.sourceTime)}`, hoursOld(data.earthquakes.sourceTime) > 6);

    function holidayList(nation) {
        const hols = holidaysFor(nation).slice(0, 4);
        const today = ukDate();
        return hols.length ? `<ul class="list">${hols.map(h => `<li>${h.date === today ? `<strong>${esc(h.name)}</strong>` : esc(h.name)}
            <span class="meta">${esc(h.date === today ? 'Today' : dayLabel(h.date))}${h.nations.length < 4 ? ` · ${esc(h.nations.join(', '))}` : ''}</span></li>`).join('')}</ul>` : '<p class="soft">None in the list yet.</p>';
    }

    function warningItems(list) {
        return `<ul class="list">${list.map(w => `<li><span class="pill" style="background:${WARN_COLOURS[w.level]};color:${w.level === 'yellow' ? '#3d3500' : '#fff'}">${esc(w.level)}</span>
            <strong>${esc(w.title)}</strong>
            <span class="meta">${esc(warnWhen(w))}</span>
            ${w.headline ? `<span class="meta">${esc(w.headline)}</span>` : ''}</li>`).join('')}</ul>`;
    }
    const warningsAsOf = () => asOf(`Checked ${clock(data.warnings.sourceTime)}`, hoursOld(data.warnings.sourceTime) > 3);
    const floodItems = list => `<ul class="list">${list.map(f => `<li>${govLink(f.url) ? `<a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.area)}</a>` : esc(f.area)}
        <span class="meta"><span style="color:${FLOOD_COLOURS[f.level]}">●</span> ${esc(FLOOD_NAMES[f.level])} · ${esc(clock(f.changed))}${f.county && !selected ? ` · ${countyLink(f.county)}` : ''}</span></li>`).join('')}</ul>`;
    const OTHER_FLOODS = {
        Scotland: ['SEPA flood updates', 'https://floodline.sepa.org.uk/floodupdates/'],
        Wales: ['Natural Resources Wales flood warnings', 'https://flood-warning.naturalresources.wales/'],
        'Northern Ireland': ['NI Direct flooding advice', 'https://www.nidirect.gov.uk/articles/flooding']
    };

    function countyPanel(id) {
        const p = props(id);
        const w = W(id);
        let html = `<a href="#" data-back class="muted">← Whole UK</a>
            <h2 style="margin-top:6px">${esc(p.name)}</h2>
            <div class="irish">${esc(p.nation)}</div>`;

        // Weather warnings first: they matter most when there are any
        const wl = (data.warnings?.warnings || []).filter(w => w.counties.includes(id));
        if (wl.length) html += section('Weather warnings', warningItems(wl) + warningsAsOf(), ['metoffice.gov.uk', 'https://www.metoffice.gov.uk/weather/warnings-and-advice/uk-warnings']);

        // Floods: near the top when there are any here, otherwise further down
        let floodHtml = '';
        if (data.floods) {
            if (p.nation === 'England') {
                const fs = data.floods.floods.filter(f => f.county === id);
                floodHtml = section('Flood alerts and warnings', (fs.length ? floodItems(fs.slice(0, 8)) + (fs.length > 8 ? `<p class="muted">and ${esc(fs.length - 8)} more on the map.</p>` : '')
                    : '<p class="soft">None in force.</p>') + asOf(`Environment Agency, checked ${clock(data.floods.sourceTime)}`, hoursOld(data.floods.sourceTime) > 3),
                    ['GOV.UK', 'https://check-for-flooding.service.gov.uk/']);
            } else if (OTHER_FLOODS[p.nation]) {
                const [label, url] = OTHER_FLOODS[p.nation];
                floodHtml = section('Flood alerts and warnings', `<p class="soft">Not shown here yet: the Environment Agency covers England only. See <a href="${esc(url)}" target="_blank" rel="noopener">${esc(label)} ↗</a>.</p>`);
            }
        }
        const floodsFirst = floodCount(id) > 0;
        if (floodsFirst) html += floodHtml;

        // Weather now
        html += section('Weather now', w ? `
            <div class="row"><span class="big">${esc(w.temp.toFixed(1))}°C</span><span class="soft">${esc(weatherText(w.code))}${w.isDay ? '' : ', night'}</span></div>
            ${w.uv != null && w.isDay && w.uv >= 0.5 ? `<p class="soft">UV index <strong>${esc(Math.round(w.uv))}</strong>: ${esc(uvText(w.uv))} ${helpFor('uv')}</p>` : ''}
            <p class="muted">Feels like ${esc(w.feels?.toFixed(0) ?? '–')}°C · wind ${esc(w.wind?.toFixed(0) ?? '–')} km/h${w.gust ? `, gusts ${esc(w.gust.toFixed(0))}` : ''} · humidity ${esc(w.humidity ?? '–')}%${w.rain ? ` · ${esc(w.rain)} mm rain` : ''}</p>
            <p class="muted">Model weather at one point in the county, not a station reading.</p>
            ${asOf(`Weather for ${clock(w.time)}`, hoursOld(w.time) > 3)}` : unavailable, ['open-meteo.com', 'https://open-meteo.com/']);

        // Next 3 days, and today's daylight
        if (w?.daily?.length) {
            html += section('Next few days', `<div class="forecast">${w.daily.map(d => `
                <div class="fday"><div class="fday-name">${esc(dayName(d.date))}</div>
                <div class="fday-temp">${esc(d.max?.toFixed(0) ?? '–')}°<span> / ${esc(d.min?.toFixed(0) ?? '–')}°</span></div>
                <div class="fday-sum">${esc(weatherText(d.code))}${d.rain >= 0.5 ? `, ${esc(d.rain.toFixed(0))} mm` : ''}</div></div>`).join('')}</div>`);
            const today = w.daily[0];
            const length = Sky.dayLength(today.sunrise, today.sunset);
            const next = w.daily[1] && Sky.dayLength(w.daily[1].sunrise, w.daily[1].sunset);
            const change = length && next ? next.minutes - length.minutes : null;
            if (today.sunrise && today.sunset) {
                html += section('Daylight today', `
                    <div class="row"><span class="big">${esc(ukTime(today.sunrise))}</span><span class="soft">sunrise</span>
                    <span class="big">${esc(ukTime(today.sunset))}</span><span class="soft">sunset</span></div>
                    ${length ? `<p class="soft">${esc(length.text)} of daylight${change == null ? '' : change === 0 ? ', about the same tomorrow'
                        : `, ${esc(Math.abs(change))} min ${change > 0 ? 'longer' : 'shorter'} tomorrow`}</p>` : ''}
                    <p class="muted">UK time.</p>`);
            }
        }

        // Air quality
        const a = data.airquality?.counties?.[id];
        html += section('Air quality', a ? `
            <div class="row"><span class="big">${esc(a.aqi)}</span><span class="soft">${esc(aqiText(a.aqi))}</span></div>
            <p class="muted">US Air Quality Index. Fine particles (PM2.5) ${esc(a.pm25 ?? '–')} µg/m³, PM10 ${esc(a.pm10 ?? '–')} µg/m³.
            A model estimate (Copernicus CAMS), not a measurement.</p>
            ${asOf(`Estimate for ${clock(a.time)}`, hoursOld(a.time) > 6)}` : unavailable, ['open-meteo.com', 'https://open-meteo.com/en/docs/air-quality-api']);

        // Northern Lights
        const au = data.aurora, chance = auroraFor(id);
        if (au && chance) {
            html += section('Northern Lights', `
                <div class="row"><span class="big">${esc(kpText(au.kpNow))}</span><span class="pill ${chance.level === 'good' ? 'down' : chance.level === 'possible' ? 'warn' : ''}">${esc(chance.text)}</span></div>
                <p class="muted">${au.kpMax > au.kpNow ? `Up to ${esc(kpText(au.kpMax))} expected around ${esc(clock(au.kpMaxTime))}. ` : ''}From ${esc(p.name)} the lights usually need about Kp ${esc(Math.round(chance.need))} to show low on the northern horizon.
                A rough guide${w?.isDay ? '. It’s daytime now' : ''}.</p>
                ${asOf(`NOAA reading for ${clock(au.sourceTime)}`, hoursOld(au.sourceTime) > 6)}`, ['NOAA', 'https://www.swpc.noaa.gov/products/aurora-30-minute-forecast']);
        }

        if (!floodsFirst) html += floodHtml;

        // Electricity
        const reg = elecRegion(id);
        if (reg) {
            const best = cleanestSlot();
            html += section('Electricity now', `
                <div class="row"><span class="big">${esc(reg.intensity)} g</span><span class="pill ${INDEX_PILL[reg.index] || ''}">${esc(reg.index)}</span></div>
                <p class="soft">CO₂ per kWh in the <strong>${esc(reg.name)}</strong> region, ${esc(reg.clean)}% from wind, solar, nuclear and hydro.</p>
                ${mixBar(reg.mix)}
                ${best ? `<p class="muted">Cleanest time in the next 24 hours across Great Britain: about ${esc(ukTime(best[0]))}${ukDate(new Date(best[0])) !== ukDate() ? ' tomorrow' : ''} (${esc(best[1])} g).</p>` : ''}
                ${asOf(`Figures for ${clock(data.electricity.sourceTime)}`, hoursOld(data.electricity.sourceTime) > 2)}`, ['carbonintensity.org.uk', 'https://carbonintensity.org.uk/']);
        } else if (data.electricity && p.nation === 'Northern Ireland') {
            html += section('Electricity now', '<p class="soft">Northern Ireland is on the all-island grid with Ireland, which this data doesn’t cover.</p>');
        }

        // Bank holidays for its nation
        if (data.holidays) html += section('Bank holidays', `<p class="soft">Next in ${esc(p.nation)}:</p>${holidayList(p.nation)}`, ['Nager.Date', 'https://date.nager.at/']);

        // Earthquakes in or just off the county
        if (data.earthquakes) {
            const qs = data.earthquakes.quakes.filter(q => q.county === id);
            html += section('Earthquakes', qs.length ? `
                <p class="soft"><strong>${esc(qs.length)}</strong> in the last year</p>
                <ul class="list">${qs.slice(0, 6).map(quakeItem).join('')}</ul>${quakesAsOf()}`
                : `<p class="soft">None in the USGS catalogue in the last year.</p>
                <p class="muted">The British Geological Survey records smaller ones that USGS doesn’t list.</p>`, ['bgs.ac.uk', 'https://earthquakes.bgs.ac.uk/']);
        }

        // Webcams
        const cams = (data.webcams?.webcams || []).filter(c => c.county === id && windyLink(c));
        if (cams.length) {
            html += section('Webcams', `
                <ul class="list">${cams.map(c => `<li><a href="${esc(windyLink(c))}" target="_blank" rel="noopener">${esc(c.name)}</a>${c.place ? ` <span class="muted">${esc(c.place)}</span>` : ''}
                    <span class="meta${camOld(c) ? ' old' : ''}">${camOld(c) ? '⚠ ' : ''}${c.updated ? esc(ago(c.updated)) : 'time unknown'}</span>${camBlock(c)}</li>`).join('')}</ul>
                <p class="muted">The most-watched cameras here. Times show when each picture last changed. Webcams provided by <a href="https://www.windy.com/" target="_blank" rel="noopener">Windy.com</a>.</p>`,
                ['windy.com', 'https://www.windy.com/webcams']);
        }
        return html;
    }

    function ukPanel() {
        const list = (rows, show) => `<ul class="list">${rows.map(([id, v]) => `<li>${countyLink(id)} <span class="meta">${esc(show(v, id))}</span></li>`).join('')}</ul>`;
        let html = `<h2>The UK now</h2><p class="panel-intro soft">Click a county for its weather warnings, weather, forecast, floods, electricity, air quality, Northern Lights chance, bank holidays, earthquakes and webcams.
            Colour the map with the buttons above it, and switch dots on and off.</p>`;

        if (data.warnings) {
            const ws = data.warnings.warnings;
            html += section('Weather warnings', (ws.length ? warningItems(ws) : '<p class="soft">No Met Office weather warnings in force or coming.</p>') + warningsAsOf(),
                ['metoffice.gov.uk', 'https://www.metoffice.gov.uk/weather/warnings-and-advice/uk-warnings']);
        }
        if (data.floods) {
            const fs = data.floods.floods;
            html += section('Floods in England', (fs.length ? floodItems(fs.slice(0, 8)) + (fs.length > 8 ? `<p class="muted">and ${esc(fs.length - 8)} more. Switch on <strong>Flood warnings</strong> to see them all.</p>` : '')
                : '<p class="soft">No flood alerts or warnings in force.</p>') + asOf(`Environment Agency, checked ${clock(data.floods.sourceTime)}`, hoursOld(data.floods.sourceTime) > 3),
                ['GOV.UK', 'https://check-for-flooding.service.gov.uk/']);
        }
        if (data.weather) {
            const temp = id => W(id)?.temp;
            html += section('Warmest counties right now', list(ranked(temp).slice(0, 5), v => `${v.toFixed(1)}°C`))
                + section('Coldest counties right now', list(ranked(temp, true).slice(0, 5), v => `${v.toFixed(1)}°C`)
                    + asOf(`Open-Meteo model weather for ${clock(data.weather.sourceTime)}`, hoursOld(data.weather.sourceTime) > 3));
        }
        const au = data.aurora;
        if (au) {
            const south = southmostAurora();
            html += section('Northern Lights', `
                <div class="row"><span class="big">${esc(kpText(au.kpNow))}</span><span class="soft">now${au.kpMax > au.kpNow ? `, up to ${esc(kpText(au.kpMax))} in the next 24 hours` : ''}</span></div>
                <p class="muted">${south ? `At that level the lights might be seen as far south as ${countyLink(south)} on a clear, dark night.` : 'Not strong enough to reach the UK in the next 24 hours.'}
                Open a county to see its chance.</p>
                ${asOf(`NOAA reading for ${clock(au.sourceTime)}`, hoursOld(au.sourceTime) > 6)}`, ['NOAA', 'https://www.swpc.noaa.gov/products/aurora-30-minute-forecast']);
        }
        if (data.holidays) {
            const rows = NATIONS.map(n => [n, holidaysFor(n)[0]]).filter(([, h]) => h);
            html += section('Next bank holidays', `<ul class="list">${rows.map(([n, h]) => `<li>${esc(n)} <span class="meta">${esc(h.name)}, ${esc(h.date === ukDate() ? 'today' : dayLabel(h.date))}</span></li>`).join('')}</ul>`, ['Nager.Date', 'https://date.nager.at/']);
        }
        if (data.airquality) {
            html += section('Worst air right now', list(ranked(id => data.airquality.counties[id]?.aqi).slice(0, 5), v => `AQI ${v}: ${aqiText(v)}`)
                + asOf(`Copernicus CAMS model estimate for ${clock(data.airquality.sourceTime)}`, hoursOld(data.airquality.sourceTime) > 6), ['open-meteo.com', 'https://open-meteo.com/en/docs/air-quality-api']);
        }
        if (data.earthquakes) {
            const qs = data.earthquakes.quakes;
            html += section('Earthquakes this year', qs.length ? `<ul class="list">${qs.slice(0, 6).map(quakeItem).join('')}</ul>${quakesAsOf()}`
                : '<p class="soft">None in the USGS catalogue in the last year.</p>', ['usgs.gov', 'https://earthquake.usgs.gov/earthquakes/map/']);
        }
        const el = data.electricity;
        if (el?.regions) {
            const regs = Object.values(el.regions).sort((a, b) => a.intensity - b.intensity);
            const best = cleanestSlot();
            html += section('Cleanest and dirtiest electricity now', `<ul class="list">${[...regs.slice(0, 3), ...regs.slice(-3)].map(r => `<li>${esc(r.name)} <span class="meta">${esc(r.intensity)} g CO₂/kWh · ${esc(r.clean)}% wind, solar, nuclear, hydro</span></li>`).join('')}</ul>
                ${el.gb ? `<p class="soft">Great Britain: <strong>${esc(el.gb.intensity)} g</strong> (${esc(el.gb.index)}).${best ? ` Cleanest in the next 24 hours: about ${esc(ukTime(best[0]))}${ukDate(new Date(best[0])) !== ukDate() ? ' tomorrow' : ''}.` : ''}</p>` : ''}
                ${asOf(`Figures for ${clock(el.sourceTime)}`, hoursOld(el.sourceTime) > 2)}`, ['carbonintensity.org.uk', 'https://carbonintensity.org.uk/']);
        }
        const r = data.rates;
        if (r?.perPound) {
            html += section('The pound', `<ul class="list">${Object.entries(r.perPound).map(([c, v]) => `<li>${esc(CURRENCY[c]?.[1] || c)} <span class="meta">${esc(CURRENCY[c]?.[0] || '')}${esc(money(v))} to £1</span></li>`).join('')}</ul>
                ${asOf(`ECB reference rates for ${ecbDay(r.date)}`, hoursOld(r.sourceTime) > 24 * 4)}`, ['ECB', SOURCE_LINK(r)]);
        }
        if (data.webcams) {
            html += section('Webcams', `<p class="soft">${esc(fmt(data.webcams.webcams.length))} of the most-watched cameras in ${esc(fmt(new Set(data.webcams.webcams.map(w => w.county)).size))} counties.
                Switch on <strong>Webcams</strong> above the map, or open a county to watch its cameras.</p>
                <p class="muted">Webcams provided by <a href="https://www.windy.com/" target="_blank" rel="noopener">Windy.com</a>.</p>`);
        }
        return html;
    }

    const SOURCE_LINK = layer => /^https:\/\//.test(layer?.source?.url || '') ? layer.source.url : '#';

    function renderPanel() {
        const panel = document.getElementById('panel');
        panel.innerHTML = selected ? countyPanel(selected) : ukPanel();
        panel.scrollTop = 0;
    }

    function selectCounty(id, opts = {}) {
        selected = id && props(id) ? id : null;
        renderPanel();
        restyle();
        updateHash();
        if (selected && opts.zoom) zoomToCounty(selected);
        viewBtn.classList.remove('show');
        if (selected && window.matchMedia('(max-width: 860px)').matches) {
            if (opts.from === 'map' || opts.from === 'search') {
                viewBtn.textContent = `View ${nameOf(selected)} ↓`;
                viewBtn.classList.add('show');
            } else if (opts.from === 'panel') {
                document.getElementById('panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        }
    }

    // ---------- Search ----------

    const fold = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    let searchMatches = [];
    const searchBox = document.getElementById('search');
    const resultsBox = document.getElementById('search-results');

    function searchCounties(query) {
        const q = fold(query.trim());
        if (q.length < 2 || !counties) return [];
        const starts = [], contains = [];
        for (const { properties: p } of counties) {
            const n = fold(p.name);
            if (n.startsWith(q) || n.split(/[\s,]+/).some(word => word.startsWith(q))) starts.push(p);
            else if (n.includes(q)) contains.push(p);
        }
        return [...starts, ...contains].slice(0, 10);
    }

    function renderResults() {
        resultsBox.hidden = !searchMatches.length;
        resultsBox.innerHTML = searchMatches.map((p, i) => `
            <li role="option" data-result="${i}"><strong>${esc(p.name)}</strong><span>${esc(p.nation)}</span></li>`).join('');
    }

    function goTo(p) {
        searchMatches = [];
        renderResults();
        searchBox.value = p.name;
        selectCounty(p.id, { zoom: true, from: 'search' });
    }

    searchBox.addEventListener('input', () => { searchMatches = searchCounties(searchBox.value); renderResults(); });
    searchBox.addEventListener('keydown', e => {
        if (e.key === 'Enter' && searchMatches[0]) { e.preventDefault(); goTo(searchMatches[0]); }
        if (e.key === 'Escape') { searchMatches = []; renderResults(); }
    });
    resultsBox.addEventListener('click', e => {
        const li = e.target.closest('[data-result]');
        if (li) goTo(searchMatches[Number(li.dataset.result)]);
    });
    document.addEventListener('click', e => { if (!e.target.closest('.search')) { searchMatches = []; renderResults(); } });

    // ---------- Header and footer ----------

    function renderMeta() {
        const stale = Object.entries(status?.layers || {}).filter(([, s]) => !s.ok);
        document.getElementById('updated').innerHTML = status
            ? `<span class="upd-ago">Updated ${esc(ago(status.builtAt))}</span><br><span class="muted">${esc(clock(status.builtAt))}</span>`
                + (stale.length ? `<br><span class="stale stale-long">Showing older data for: ${esc(stale.map(([n]) => n).join(', '))}</span>`
                    + `<span class="stale stale-short">⚠ older: ${esc(stale.map(([n]) => n).join(', '))}</span>` : '')
            : 'Update time unknown';

        const sources = LAYERS.map(n => data[n]?.source).filter(Boolean);
        sources.push({ name: 'Ordnance Survey Boundary-Line (contains OS data © Crown copyright and database right)', url: 'https://www.ordnancesurvey.co.uk/products/boundary-line', licence: 'Open Government Licence', licenceUrl: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/' });
        sources.push({ name: 'OSNI Open Data county boundaries (© Crown copyright)', url: 'https://www.spatialni.gov.uk/', licence: 'Open Government Licence', licenceUrl: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/' });
        document.getElementById('footer').innerHTML = `<strong>Data sources</strong> · refreshed every hour, slower datasets daily. Times are shown in your own time zone unless marked UK time.
            <ul>${sources.map(s => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a> (${/^https:\/\//.test(s.licenceUrl || '') ? `<a href="${esc(s.licenceUrl)}" target="_blank" rel="noopener">${esc(s.licence)}</a>` : esc(s.licence)})</li>`).join('')}</ul>
            <p style="margin-top:8px">Counties are England’s ceremonial counties, Wales’s preserved counties, Scotland’s lieutenancy areas and Northern Ireland’s six counties.
            UK Now is an independent project and isn't affiliated with any of these organisations.
            Sister sites: <a href="https://jimcottam1.github.io/ireland-now/">Ireland Now</a> · <a href="https://jimcottam1.github.io/world-now/">World Now</a>.</p>`;
    }

    // ---------- Start ----------

    async function load(name) {
        try {
            const res = await fetch(`data/${name}.json`, { cache: 'no-cache' });
            if (res.ok) data[name] = await res.json();
        } catch { /* layer stays missing; panels show "not available" */ }
    }

    async function start() {
        const initial = readHash();
        const [countyRes, statusRes] = await Promise.all([
            fetch('data/counties.geojson'),
            fetch('data/status.json', { cache: 'no-cache' }).catch(() => null),
            ...LAYERS.map(load)
        ]);
        counties = (await countyRes.json()).features;
        status = statusRes?.ok ? await statusRes.json() : null;

        renderControls();
        renderLegend();
        drawCounties();
        drawOverlays();
        renderNational();
        renderMeta();
        // The page's layout settles after the first paint; fit the UK to the map's real size
        map.invalidateSize();
        if (!initial) map.fitBounds(HOME, { animate: false });
        selectCounty(initial, { zoom: true });
    }

    // ---------- Keep an open page up to date ----------

    const REFRESH_MINUTES = 10;
    async function refresh() {
        try {
            const res = await fetch('data/status.json', { cache: 'no-cache' });
            if (!res.ok) return;
            const next = await res.json();
            if (status && next.builtAt === status.builtAt) { renderMeta(); return; }
            await Promise.all(LAYERS.map(load));
            status = next;
            const panel = document.getElementById('panel');
            const scroll = panel.scrollTop;
            // Keep any open camera playing: only redraw the panel when none is open
            const playing = panel.querySelector('.cam-box iframe');
            drawOverlays();
            restyle();
            renderLegend();
            renderNational();
            renderMeta();
            if (!playing) { renderPanel(); panel.scrollTop = scroll; }
        } catch { /* offline for a moment: try again next time */ }
    }
    setInterval(refresh, REFRESH_MINUTES * 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

    window.addEventListener('hashchange', () => {
        if (!counties) return;
        const id = readHash();
        for (const [key, on] of Object.entries(overlays)) {
            if (on && !map.hasLayer(overlayLayers[key])) overlayLayers[key].addTo(map);
            if (!on && map.hasLayer(overlayLayers[key])) overlayLayers[key].remove();
        }
        renderControls(); renderLegend(); restyle();
        if (id !== selected) selectCounty(id, { zoom: true });
    });

    start();
})();
