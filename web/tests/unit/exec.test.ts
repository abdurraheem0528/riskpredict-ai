import { describe, expect, it } from 'vitest';
import * as demo from '../../src/screens/exec/demo';
import * as ov from '../../src/screens/exec/overview';
import { risks, entities } from '../fixtures/data';
import { spendOf } from '../../src/map/straits';
import {
  chokeRows, chooseStep, firstStep, kindScores, money, postureLine, postureOf, reachWords, riskAction, riskStatement, shortAgo, spendAtRisk, storySpend,
  spendAtRiskBySupplier, suppliersExposed, spendNote, whoWords, yearlySpend,
} from '../../src/screens/exec/model';

describe('executive model', () => {
  it('posture is the mean of the five highest scores', () => {
    expect(postureOf([])).toBe(0);
    expect(postureOf([10, 20, 30, 40, 50, 90].map((score) => ({ score })))).toBe(46);
  });

  it('the sentence names the change over the chosen range, and the trend line meets it', () => {
    expect(postureLine(65, 30)).toBe('Overall risk is 65 of 100, up 7 this month.');
    expect(postureLine(65, 7)).toBe('Overall risk is 65 of 100, up 2 this week.');
    expect(postureLine(65, 90)).toBe('Overall risk is 65 of 100, up 9 in 90 days.');
    expect(postureLine(0, 30)).toBe('Overall risk is 0 of 100, no change this month.');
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

  it('yearly spend is always the suppliers’ own, in the currency most of them are paid in', () => {
    const usd = (id: string, spend: number) => ({ id, spend, currency: 'USD' });
    expect(yearlySpend([usd('a', 100), usd('b', 50)], 'EUR')).toEqual({ total: 150, currency: 'USD', live: true, counted: 2, known: 2 });
    const mixed = yearlySpend([usd('a', 100), usd('b', 50), { id: 'c', spend: 900, currency: 'TWD' }, { id: 'd', spend: 7, currency: null }], 'EUR');
    expect(mixed).toEqual({ total: 150, currency: 'USD', live: true, counted: 2, known: 4 });
    expect(spendNote(mixed, 30)).toBe('20% of $150 yearly spend, 2 of 4 suppliers');
  });

  it('never makes a spend up: with none it is 0, and the note says what to add', () => {
    const none = yearlySpend([{ id: 'a', spend: null, currency: null }], 'USD');
    expect([none.total, none.live, spendNote(none, 0)]).toEqual([0, false, 'Add annual spend to your suppliers']);
    expect(spendNote(yearlySpend([{ id: 'a', spend: 5, currency: null }], 'USD'), 0)).toBe('Add a currency to your suppliers’ spend');
    expect(spendNote(yearlySpend([{ id: 'a', spend: 5, currency: 'USD' }], 'USD'), 0)).toBe('No risk touches a supplier with spend yet');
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

  describe('each risk as a risk to the business', () => {
    const byKey = (k: string) => risks.find((r) => r.story.key === k)!;
    const country = (c: string) => ({ NLD: 'Netherlands', TWN: 'Taiwan', MYS: 'Malaysia', VNM: 'Vietnam' })[c] ?? c;

    it('says what could go wrong, never the headline', () => {
      expect(riskStatement(byKey('logistics|chokepoint:bab_el_mandeb'), country)).toBe('Shipments through Bab el-Mandeb may be delayed or rerouted.');
      expect(riskStatement(byKey('logistics|port:VNHPH'), country)).toBe('Goods moving through Haiphong may be held up.');
      expect(riskStatement(byKey('trade_policy|country:NLD'), country)).toBe('New trade rules in the Netherlands could hold up goods at your 2 sites.');
      expect(riskStatement(byKey('sanctions|country:MYS'), country)).toBe('Sanctions in Malaysia could stop you buying from suppliers there.');
      expect(riskStatement(byKey('natural_hazard|country:VNM'), country)).toBe('A flood in Vietnam could stop work at Haiphong Cable & Harness.');
      expect(riskStatement(byKey('financial|currency:EUR/TWD'), country)).toBe('A swing in the Taiwan dollar could raise what you pay suppliers.');
      for (const r of risks) if (r.lead) expect(riskStatement(r, country)).not.toContain(r.lead.title);
    });

    it('names what a risk reaches and who to call', () => {
      const red = byKey('logistics|chokepoint:bab_el_mandeb');
      expect(reachWords(red)).toBe('7 suppliers and 8 routes');
      expect(whoWords(red)).toBe('Formosa Microcircuits and 6 other suppliers');
      expect(reachWords(byKey('cyber|country:TWN'))).toBe('Formosa Microcircuits');
      expect(whoWords(byKey('trade_policy|country:NLD'))).toBe('Atlas Eindhoven Assembly Plant and Atlas Rotterdam Distribution Centre');
    });

    it('gives the top risks a different step each, and keeps a model step only when it is new', () => {
      const steps = risks.slice(0, 5).map((r) => riskAction(r, country));
      expect(new Set(steps).size).toBe(5);
      const r = risks[0];
      const model = { text: 'Book space on the Cape route now.\nMore.', source: 'groq' };
      expect(chooseStep(r, model, new Set())).toBe('Book space on the Cape route now.');
      expect(chooseStep(r, model, new Set(['Book space on the Cape route now.']))).toBe(riskAction(r));
      expect(chooseStep(r, { text: 'Ask the supplier how it is affected.', source: 'template' }, new Set())).toBe(riskAction(r));
    });

    it('adds up the spend with the suppliers a risk reaches, in one currency only', () => {
      const by = new Map(entities.map((e) => [e.id, { spend: spendOf(e.exposure.annual_spend), currency: e.exposure.spend_currency ?? null }]));
      const s = storySpend(byKey('logistics|chokepoint:bab_el_mandeb'), by);
      expect(s?.currency).toBe('USD');
      expect(s!.total).toBeGreaterThan(0);
      expect(storySpend(byKey('trade_policy|country:NLD'), by)).toBeNull();
      const mixed = new Map([...by].map(([id, v], i) => [id, { ...v, currency: i % 2 ? 'EUR' : v.currency }]));
      expect(storySpend(byKey('logistics|chokepoint:bab_el_mandeb'), mixed)).toBeNull();
    });
  });
});

// --- the executive Overview (src/screens/exec/overview.ts) ------------------------------------

describe('executive overview', () => {
  const r = (score: number, i: number) => ({ ...risks[0], id: `r${i}`, score }) as (typeof risks)[number];
  it('drivers add up to the score exactly (the mean of the five highest)', () => {
    const list = [61, 30, 24, 20, 18, 12].map(r);
    const score = Math.round((61 + 30 + 24 + 20 + 18) / 5);
    const d = ov.drivers(list, score);
    expect(d.named.map((n) => n.points)).toEqual([12, 6, 5]);
    expect(d.restCount).toBe(2);
    expect(d.named.reduce((a, n) => a + n.points, 0) + d.rest).toBe(score);
  });
  it('finds the day the score last rose through a limit and stayed above', () => {
    expect(ov.crossedAgo([50, 58, 61, 59, 62, 65], 60)).toBe(1);
    expect(ov.crossedAgo([50, 55, 58], 60)).toBeNull();
    expect(ov.crossedAgo([70, 71, 72], 60)).toBeNull();
  });
  it('says when a 1 in 20 chance of Critical applies, and only then', () => {
    const now = new Date('2026-12-16T12:00:00Z');
    const top = risks[0];
    const near = { mid: 72, lo80: 64, hi80: 79, lo95: 60, hi95: 84 };
    expect(ov.summary(65, [55, 58, 61, 63, 65], near, top, now)).toMatch(/1 in 20 chance it reaches Critical\.$/);
    const far = { mid: 40, lo80: 35, hi80: 45, lo95: 30, hi95: 50 };
    expect(ov.summary(31, [25, 28, 31], far, top, now)).toMatch(/^Risk is low, mostly from .+\. By March it is likely between 35 and 45\.$/);
    expect(ov.summary(0, [0], far, undefined, now)).toBe('No open risk touches your suppliers right now.');
  });
  it('counts risks by level in words', () => {
    expect(ov.levelCountText(ov.levelCounts([61, 30, 24].map(r)))).toBe('1 High, 2 lower');
    expect(ov.levelCountText(ov.levelCounts([85].map(r)))).toBe('1 Critical');
  });
  it('allows undo for 24 hours only', () => {
    const at = Date.parse('2026-12-16T10:00:00Z');
    expect(ov.canUndo({ status: 'accepted', at }, at + ov.DAY - 1)).toBe(true);
    expect(ov.canUndo({ status: 'accepted', at }, at + ov.DAY)).toBe(false);
    expect(ov.canUndo(undefined, at)).toBe(false);
  });
  it('keeps the forecast bands nested and widening', () => {
    const f = ov.forecast(65, 90);
    expect(f[0]).toMatchObject({ lo80: 65, hi80: 65 });
    const end = f[90];
    expect(end.lo95).toBeLessThanOrEqual(end.lo80);
    expect(end.hi95).toBeGreaterThanOrEqual(end.hi80);
    expect(end.hi80 - end.lo80).toBeGreaterThan(f[30].hi80 - f[30].lo80);
  });
});

describe('first-run data', () => {
  const ent = (id: string) => ({ id }) as never;
  const story = (score: number, ids: string[]) => ({ score, entity: ent(ids[0]), story: { entities: ids.slice(1).map(ent) } }) as never;
  const sup = (id: string, spend: number | null, currency: string | null = 'USD') => ({ id, spend, currency });

  it('spend at risk by supplier: spend times the worst score touching it', () => {
    const stories = [story(50, ['a']), story(80, ['a', 'b']), story(90, ['z'])];
    const v = spendAtRiskBySupplier(stories, [sup('a', 1000), sup('b', 500), sup('c', 900)], 'USD');
    expect(v).toBeCloseTo(1000 * 0.8 + 500 * 0.8);
  });

  it('skips suppliers without spend or in another currency, and is 0 with no risks', () => {
    const stories = [story(60, ['a', 'b', 'c'])];
    expect(spendAtRiskBySupplier(stories, [sup('a', null), sup('b', 100, 'EUR'), sup('c', 100, null)], 'USD')).toBe(0);
    expect(spendAtRiskBySupplier([], [sup('a', 100)], 'USD')).toBe(0);
  });

  it('trims the past series to the workspace age and always ends with today', () => {
    const full = demo.postureSeries(65);
    expect(ov.trimPast(full, 0)).toEqual([65]);
    const two = ov.trimPast(full, 1);
    expect(two).toHaveLength(2);
    expect(two[1]).toBe(65);
    expect(ov.trimPast(full, 30)).toHaveLength(31);
    expect(ov.trimPast(full, 5000)).toEqual(full);
    expect(ov.trimPast(full, NaN)).toEqual([65]);
  });

  it('ageInDays floors, and is 0 for missing, invalid or future dates', () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    expect(ov.ageInDays('2026-12-17T11:59:00Z', now)).toBe(0);
    expect(ov.ageInDays('2026-12-15T11:00:00Z', now)).toBe(2);
    expect(ov.ageInDays(undefined, now)).toBe(0);
    expect(ov.ageInDays('nope', now)).toBe(0);
    expect(ov.ageInDays('2027-01-01T00:00:00Z', now)).toBe(0);
  });

  it('change30, crossedAgo and summary are safe on short series', () => {
    expect(ov.change30([65])).toEqual({ d: 0, text: 'No history yet' });
    expect(ov.change30([])).toEqual({ d: 0, text: 'No history yet' });
    expect(ov.change30([60, 65]).text).toBe('Up 5 since yesterday, worse');
    expect(ov.change30([60, 60, 65]).text).toBe('Up 5 in 2 days, worse');
    expect(ov.change30(demo.postureSeries(65)).text).toMatch(/in 30 days/);
    expect(ov.crossedAgo([85], 80)).toBeNull();
    expect(ov.crossedAgo([], 80)).toBeNull();
    expect(ov.crossedAgo([70, 85], 80)).toBe(0);
    const top = risks[0];
    const end = ov.forecast(65)[90];
    for (const s of [[65], [60, 65]]) {
      const t = ov.summary(65, s, end, top, new Date('2026-12-17'));
      expect(t).not.toMatch(/NaN|undefined|crossed/);
    }
  });
});

describe('limit chart with a short past', () => {
  const band = (mid: number) => ({ mid, lo80: mid - 3, hi80: mid + 3, lo95: mid - 5, hi95: mid + 5 });
  const future = Array.from({ length: 91 }, (_, d) => band(40 + d / 10));

  it('says what it shows when there is only today', async () => {
    const { chartLabel } = await import('../../src/screens/exec/Chart');
    const label = chartLabel([40], future, 40, new Date('2026-12-01T12:00:00Z'));
    expect(label).toMatch(/^Risk score today and the forecast for the next 3 months\./);
    expect(label).not.toMatch(/last 0|NaN|undefined/);
    expect(chartLabel([38, 39, 40], future, 40, new Date('2026-12-01T12:00:00Z'))).toMatch(/^Risk score over the last 2 days and the next 3 months\./);
  });

  it('draws one point of past without NaN and starts the axis at today', async () => {
    const { render } = await import('@testing-library/react');
    const { createElement } = await import('react');
    const { Chart } = await import('../../src/screens/exec/Chart');
    const { container } = render(createElement(Chart, { past: [40], future, score: 40, now: new Date('2026-12-01T12:00:00Z') }));
    expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
    const ticks = [...container.querySelectorAll('.hxl')].map((e) => e.textContent);
    expect(ticks[0]).toBe('Today');
    expect(new Set(ticks).size).toBe(ticks.length);
  });
});
