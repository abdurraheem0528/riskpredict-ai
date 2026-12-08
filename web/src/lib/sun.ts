// Where the sun is overhead: the subsolar point, from the low-precision solar position of the
// Astronomical Almanac (good to about 0.01° in declination for 1950–2050; far finer than a
// terminator drawn on a globe needs).

const RAD = Math.PI / 180;
const wrap180 = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

/** The subsolar point at a time: `[lon, lat]` in degrees, lon in [-180, 180). */
export function subsolar(at: Date | number = Date.now()): [number, number] {
  const ms = typeof at === 'number' ? at : at.getTime();
  const n = ms / 86_400_000 + 2440587.5 - 2451545.0; // days since J2000.0
  const L = 280.46 + 0.9856474 * n; // mean longitude
  const g = (357.528 + 0.9856003 * n) * RAD; // mean anomaly
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD; // ecliptic longitude
  const eps = (23.439 - 0.0000004 * n) * RAD; // obliquity of the ecliptic
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)) / RAD; // right ascension
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda)) / RAD; // declination
  const gmst = 18.697374558 + 24.06570982441908 * n; // Greenwich mean sidereal time, hours
  return [wrap180(ra - gmst * 15), dec];
}

/** A lon/lat as a unit vector: x towards (0, 0), y towards (90°E, 0), z to the north pole. */
export function unit([lon, lat]: [number, number]): [number, number, number] {
  const l = lon * RAD;
  const p = lat * RAD;
  return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
}
