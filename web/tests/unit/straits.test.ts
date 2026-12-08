// Strait circles: sizing by spend matched on the route's first port, never across currencies,
// with the route-count fallback; area in proportion to the value; and the what-if reroute.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { R_MAX, R_MIN, sizeStraits, spendOf, straitRadius, straitValueText, type StraitRoute, type StraitSupplier } from '../../src/map/straits';
import { decodeNetwork, reroute, routePath, type LanesFile, type Network } from '../../src/map/lanes';
import type { LonLat } from '../../src/map/geo';

const routes: StraitRoute[] = [
  { id: 'r1', name: 'Busan to Rotterdam', port: 'KRPUS', passes: ['malacca', 'bab_el_mandeb', 'suez'] },
  { id: 'r2', name: 'Kaohsiung to Rotterdam', port: 'TWKHH', passes: ['malacca', 'bab_el_mandeb', 'suez'] },
  { id: 'r3', name: 'Busan to Los Angeles', port: 'KRPUS', passes: [] },
  { id: 'r4', name: 'Penang to Rotterdam', port: 'MYPEN', passes: ['malacca', 'malacca', 'bab_el_mandeb'] },
];
const usd = (id: string, port: string | null, spend: number | null): StraitSupplier => ({ id, port, spend, currency: 'USD' });
const byId = (s: ReturnType<typeof sizeStraits>) => Object.fromEntries(s.straits.map((x) => [x.id, x]));

describe('sizeStraits', () => {
  it('adds the spend of suppliers whose main port is the route’s first port, once per circle', () => {
    const s = sizeStraits(routes, [usd('hanbit', 'KRPUS', 1_900_000), usd('formosa', 'TWKHH', 4_200_000), usd('penang', 'MYPEN', 2_600_000), usd('rhein', 'DEHAM', 9_000_000)]);
    expect(s.mode).toBe('spend');
    expect(s.currency).toBe('USD');
    const c = byId(s);
    // Hanbit is behind r1 and r3, but counts once at Malacca; Rhein ships from no drawn route's port.
    expect(c.malacca.value).toBe(1_900_000 + 4_200_000 + 2_600_000);
    expect(c.malacca.suppliers).toEqual(['hanbit', 'formosa', 'penang']);
    expect(c.suez.value).toBe(1_900_000 + 4_200_000);
    expect(c.malacca.routes).toEqual(['r1', 'r2', 'r4']); // r4 passes Malacca twice, listed once
    expect(Object.keys(c).sort()).toEqual(['bab_el_mandeb', 'malacca', 'suez']);
  });

  it('never adds two currencies: mixed currencies fall back to route counts', () => {
    const s = sizeStraits(routes, [usd('hanbit', 'KRPUS', 1_900_000), { id: 'formosa', port: 'TWKHH', spend: 4_200_000, currency: 'EUR' }]);
    expect(s.mode).toBe('routes');
    expect(s.currency).toBeNull();
    const c = byId(s);
    expect(c.malacca.value).toBe(3);
    expect(c.suez.value).toBe(2);
    expect(straitValueText(s, c.malacca)).toBe('3 routes');
  });

  it('falls back to route counts when no supplier matches, none has a spend, or a currency is missing', () => {
    expect(sizeStraits(routes, []).mode).toBe('routes');
    expect(sizeStraits(routes, [usd('hanbit', 'KRPUS', null)]).mode).toBe('routes');
    expect(sizeStraits(routes, [usd('elsewhere', 'NLRTM', 5)]).mode).toBe('routes');
    expect(sizeStraits(routes, [{ id: 'x', port: 'KRPUS', spend: 5, currency: null }]).mode).toBe('routes');
    expect(straitValueText({ mode: 'routes', currency: null }, { value: 1, routes: ['r'] })).toBe('1 route');
  });

  it('writes the spend compactly in its own currency', () => {
    expect(straitValueText({ mode: 'spend', currency: 'USD' }, { value: 15_200_000, routes: [] })).toBe('$15.2M/yr');
    expect(straitValueText({ mode: 'spend', currency: 'EUR' }, { value: 840_000, routes: [] })).toBe('€840K/yr');
  });

  it('reads the API’s decimal strings', () => {
    expect(spendOf('125000.00')).toBe(125000);
    expect(spendOf(null)).toBeNull();
    expect(spendOf('')).toBeNull();
    expect(spendOf('-4')).toBeNull();
    expect(spendOf('lots')).toBeNull();
  });
});

describe('straitRadius', () => {
  it('makes the area proportional to the value, the largest at the maximum', () => {
    expect(straitRadius(100, 100)).toBe(R_MAX);
    // a quarter of the value is a quarter of the area: half the radius
    expect(straitRadius(25, 100)).toBeCloseTo(R_MAX / 2);
    const a = straitRadius(64, 100), b = straitRadius(36, 100);
    expect((a * a) / (b * b)).toBeCloseTo(64 / 36);
  });

  it('clamps to 10–34 px', () => {
    expect(R_MIN).toBe(10);
    expect(R_MAX).toBe(34);
    expect(straitRadius(1, 1_000_000)).toBe(R_MIN);
    expect(straitRadius(0, 100)).toBe(R_MIN);
    expect(straitRadius(200, 100)).toBe(R_MAX);
    expect(straitRadius(5, 0)).toBe(R_MIN);
  });
});

describe('reroute (the what-if lane)', () => {
  const real: Network = decodeNetwork(JSON.parse(readFileSync(resolve(process.cwd(), 'public/map/lanes.json'), 'utf8')) as LanesFile);
  const KAOHSIUNG: LonLat = [120.27, 22.6];
  const ROTTERDAM: LonLat = [4.4, 51.9];
  const route = { id: 'r', origin: KAOHSIUNG, dest: ROTTERDAM, chokepoints: ['suez', 'bab_el_mandeb'] };

  it('goes round the Cape with Bab el-Mandeb shut, and not back up to Suez', () => {
    expect(routePath(real, KAOHSIUNG, route.chokepoints, ROTTERDAM)!.passes).toContain('bab_el_mandeb');
    const p = reroute(real, route, new Set(['bab_el_mandeb']))!;
    expect(p.passes).toContain('cape_of_good_hope');
    expect(p.passes).not.toContain('bab_el_mandeb');
    expect(p.passes).not.toContain('suez');
  });

  it('is null with nothing shut', () => {
    expect(reroute(real, route, new Set())).toBeNull();
  });
});
