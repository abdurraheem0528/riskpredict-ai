import { describe, expect, it } from 'vitest';
import { subsolar, unit } from '../../src/lib/sun';

const near = (a: number, b: number, tol = 1) => Math.abs(((a - b + 540) % 360) - 180) <= tol;

describe('subsolar', () => {
  it('is on the equator at the March 2024 equinox, under the meridian where it is noon', () => {
    // Equinox 2024-03-20 03:06 UTC; apparent noon then is near 135.3°E (equation of time −7.6 min).
    const [lon, lat] = subsolar(new Date('2024-03-20T03:06:00Z'));
    expect(Math.abs(lat)).toBeLessThan(1);
    expect(near(lon, 135.3)).toBe(true);
  });

  it('is on the Tropic of Cancer at the June 2024 solstice', () => {
    // Solstice 2024-06-20 20:51 UTC; noon then is near 132.4°W (equation of time −1.5 min).
    const [lon, lat] = subsolar(new Date('2024-06-20T20:51:00Z'));
    expect(Math.abs(lat - 23.44)).toBeLessThan(1);
    expect(near(lon, -132.4)).toBe(true);
  });

  it('takes a timestamp too, and gives a unit vector', () => {
    const t = Date.UTC(2024, 0, 1);
    expect(subsolar(t)).toEqual(subsolar(new Date(t)));
    const v = unit([45, 30]);
    expect(Math.hypot(...v)).toBeCloseTo(1, 9);
    expect(unit([0, 90])[2]).toBeCloseTo(1, 9);
  });
});
