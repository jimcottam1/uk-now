// British National Grid (OSGB36 eastings and northings, EPSG:27700) to WGS84 longitude and latitude.
// Ordnance Survey's own formulas ("A guide to coordinate systems in Great Britain"): the inverse transverse
// Mercator on the Airy 1830 ellipsoid, then a Helmert shift to WGS84. Good to a few metres, plenty for borders.

const AIRY = { a: 6377563.396, b: 6356256.909 };
const WGS = { a: 6378137, b: 6356752.3142 };
const F0 = 0.9996012717, LAT0 = 49 * Math.PI / 180, LON0 = -2 * Math.PI / 180, N0 = -100000, E0 = 400000;
// OSGB36 to WGS84 (OS guide, section 6.6, reversed)
const HELMERT = { tx: 446.448, ty: -125.157, tz: 542.06, s: -20.4894e-6, rx: 0.1502, ry: 0.247, rz: 0.8421 };

function gridToOsgb(E, N) {
    const { a, b } = AIRY;
    const e2 = 1 - (b * b) / (a * a), n = (a - b) / (a + b), n2 = n * n, n3 = n2 * n;
    let lat = LAT0, M = 0;
    do {
        lat = (N - N0 - M) / (a * F0) + lat;
        const d = lat - LAT0, s = lat + LAT0;
        M = b * F0 * ((1 + n + 1.25 * n2 + 1.25 * n3) * d
            - (3 * n + 3 * n2 + 2.625 * n3) * Math.sin(d) * Math.cos(s)
            + (1.875 * n2 + 1.875 * n3) * Math.sin(2 * d) * Math.cos(2 * s)
            - (35 / 24) * n3 * Math.sin(3 * d) * Math.cos(3 * s));
    } while (Math.abs(N - N0 - M) >= 0.00001);
    const sin = Math.sin(lat), cos = Math.cos(lat), tan = Math.tan(lat);
    const nu = a * F0 / Math.sqrt(1 - e2 * sin * sin);
    const rho = a * F0 * (1 - e2) / Math.pow(1 - e2 * sin * sin, 1.5);
    const eta2 = nu / rho - 1;
    const t2 = tan * tan, t4 = t2 * t2, t6 = t4 * t2, sec = 1 / cos;
    const VII = tan / (2 * rho * nu);
    const VIII = tan / (24 * rho * nu ** 3) * (5 + 3 * t2 + eta2 - 9 * t2 * eta2);
    const IX = tan / (720 * rho * nu ** 5) * (61 + 90 * t2 + 45 * t4);
    const X = sec / nu;
    const XI = sec / (6 * nu ** 3) * (nu / rho + 2 * t2);
    const XII = sec / (120 * nu ** 5) * (5 + 28 * t2 + 24 * t4);
    const XIIA = sec / (5040 * nu ** 7) * (61 + 662 * t2 + 1320 * t4 + 720 * t6);
    const dE = E - E0;
    return {
        lat: lat - VII * dE ** 2 + VIII * dE ** 4 - IX * dE ** 6,
        lon: LON0 + X * dE - XI * dE ** 3 + XII * dE ** 5 - XIIA * dE ** 7
    };
}

function toCartesian(lat, lon, { a, b }) {
    const e2 = 1 - (b * b) / (a * a), nu = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
    return [nu * Math.cos(lat) * Math.cos(lon), nu * Math.cos(lat) * Math.sin(lon), (1 - e2) * nu * Math.sin(lat)];
}

function fromCartesian([x, y, z], { a, b }) {
    const e2 = 1 - (b * b) / (a * a), p = Math.hypot(x, y);
    let lat = Math.atan2(z, p * (1 - e2)), prev;
    do {
        prev = lat;
        const nu = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
        lat = Math.atan2(z + e2 * nu * Math.sin(lat), p);
    } while (Math.abs(lat - prev) > 1e-12);
    return { lat, lon: Math.atan2(y, x) };
}

/** [easting, northing] on the British National Grid to [lon, lat] in WGS84 degrees. */
function osgbToWgs84(E, N) {
    const o = gridToOsgb(E, N);
    const [x, y, z] = toCartesian(o.lat, o.lon, AIRY);
    const { tx, ty, tz, s } = HELMERT;
    const sec = Math.PI / (180 * 3600);
    const rx = HELMERT.rx * sec, ry = HELMERT.ry * sec, rz = HELMERT.rz * sec;
    const x2 = tx + (1 + s) * x - rz * y + ry * z;
    const y2 = ty + rz * x + (1 + s) * y - rx * z;
    const z2 = tz - ry * x + rx * y + (1 + s) * z;
    const w = fromCartesian([x2, y2, z2], WGS);
    return [w.lon * 180 / Math.PI, w.lat * 180 / Math.PI];
}

module.exports = { osgbToWgs84 };
