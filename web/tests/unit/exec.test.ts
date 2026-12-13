import { describe, expect, it } from 'vitest';
import * as demo from '../../src/screens/exec/demo';
import { chokeRows, firstStep, kindScores, money, postureLine, postureOf, shortAgo, spendAtRisk, suppliersExposed, yearlySpend } from '../../src/screens/exec/model';

describe('executive model', () => {
  it('posture is the mean of the five highest scores', () => {
    expect(postureOf([])).toBe(0);
    expect(postureOf([10, 20, 30, 40, 50, 90].map((score) => ({ score })))).toBe(46);
  });

  it('the sentence names the change over the chosen range, and the trend line meets it', () => {
    expect(postureLine(65, 30)).toBe('Posture is 65, up 7 this month.');
    expect(postureLine(65, 7)).toBe('Posture is 65, up 2 this week.');
    expect(postureLine(65, 90)).toBe('Posture is 65, up 9 in 90 days.');
    expect(postureLine(0, 30)).toBe('Posture is 0, no change this month.');
    const s = demo.postureSeries(65);
    expect(s).toHaveLength(91);
    expect(s[90]).toBe(65);
    for (const r of [7, 30, 90] as demo.Range[]) expect(Math.round(65 - s[90 - r])).toBe(demo.RISE[r]);
    expect(demo.postureSeries(65)).toEqual(s); // the same every time
    expect(Math.min(...demo.postureSeries(3))).toBeGreaterThanOrEqual(1);
  });

  it('scores by kind: the highest of each, at most five, with last month beside it', () => {
    const k = kindScores([
      { category: 'logistics', score: 34 }, { category: 'logistics', score: 20 },
      { category: 'trade_policy', score: 25 }, { category: 'cyber', score: 5 },
    ]);
    expect(k.map((x) => [x.c, x.score, x.n])).toEqual([['logistics', 34, 2], ['trade_policy', 25, 1], ['cyber', 5, 1]]);
    expect(k[0].before).toBe(demo.kindBefore('logistics', 34));
    expect(k[0].before).toBeLessThan(34);
  });

  it('yearly spend is live only in one currency', () => {
    expect(yearlySpend([{ id: 'a', spend: 100, currency: 'USD' }, { id: 'b', spend: 50, currency: 'USD' }], 'EUR')).toEqual({ total: 150, currency: 'USD', live: true });
    expect(yearlySpend([{ id: 'a', spend: 100, currency: 'USD' }, { id: 'b', spend: 50, currency: 'TWD' }], 'EUR')).toEqual({ total: demo.YEARLY_SPEND, currency: 'EUR', live: false });
    expect(yearlySpend([], 'USD').live).toBe(false);
  });

  it('chokepoints share the spend by routes, and spend at risk weighs it by the worst score', () => {
    const passes = new Map([['r1', ['suez', 'bab']], ['r2', ['bab']], ['r3', ['malacca']], ['r4', []]]);
    const names = new Map([['bab', 'Bab el-Mandeb'], ['suez', 'Suez Canal']]);
    const at = new Map([['bab', 50]]);
    const rows = chokeRows(passes, names, at, 400);
    expect(rows.map((r) => [r.name, r.routes, r.spend, r.score])).toEqual([
      ['Bab el-Mandeb', 2, 200, 50],
      ['Malacca', 1, 100, null],
      ['Suez Canal', 1, 100, null],
    ]);
    expect(spendAtRisk(passes, at, 400)).toBe(100);
    expect(spendAtRisk(new Map(), at, 400)).toBe(0);
  });

  it('suppliers reached by an open risk count once', () => {
    const e = (id: string) => ({ id }) as never;
    const stories = [{ entity: e('a'), story: { entities: [e('b'), e('x')] } }, { entity: e('a'), story: { entities: [] } }] as never;
    expect(suppliersExposed(stories, new Set(['a', 'b', 'c']))).toBe(2);
  });

  it('small words: the first step, money and how long ago', () => {
    expect(firstStep('Book space on the Cape route now. It adds ten days.\nTell customers.')).toBe('Book space on the Cape route now.');
    expect(firstStep('  ')).toBeNull();
    expect(money(3_100_000, 'USD')).toBe('$3.1M');
    expect(money(840_000, 'EUR')).toBe('€840K');
    const now = Date.parse('2026-12-13T12:00:00Z');
    expect(shortAgo('2026-12-13T11:59:48Z', now)).toBe('12 s');
    expect(shortAgo('2026-12-13T11:52:00Z', now)).toBe('8 min');
    expect(shortAgo('2026-12-13T09:00:00Z', now)).toBe('3 h');
    expect(shortAgo('2026-12-11T12:00:00Z', now)).toBe('2 d');
    expect(shortAgo(null, now)).toBe('never');
  });
});
