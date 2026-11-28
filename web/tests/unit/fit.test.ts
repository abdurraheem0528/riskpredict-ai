// How many steps and news items the risk page shows so that it fits its sheet (src/lib/fit.ts).
import { describe, expect, it } from 'vitest';
import { fitCounts, fitNeed, measureSheet, type FitInput } from '../../src/lib/fit';

// Three 3-line steps (18 px lines, 6 px apart) and two 2-line news items (40 px, 8 px apart),
// under 400 px of everything else; the toggle adds 28 px when it shows.
const base: FitInput = { available: 700, fixed: 400, steps: [54, 54, 54], stepGap: 6, news: [40, 40], newsGap: 8, toggle: 28 };
const at = (available: number, more: Partial<FitInput> = {}) => fitCounts({ ...base, ...more, available });

describe('fitting the risk page', () => {
  it('shows everything when everything fits', () => {
    expect(fitNeed(base, 3, 2)).toBe(400 + 174 + 88);
    expect(at(700)).toEqual({ steps: 3, news: 2, fits: true });
    expect(at(662)).toEqual({ steps: 3, news: 2, fits: true }); // to the pixel
  });
  it('holds back the last step when the page is over by less than one step', () => {
    // 1 px over; two steps and the toggle need 630
    expect(at(661)).toEqual({ steps: 2, news: 2, fits: true });
    expect(at(630)).toEqual({ steps: 2, news: 2, fits: true });
  });
  it('holds back steps from the last, down to one', () => {
    expect(at(629)).toEqual({ steps: 1, news: 2, fits: true });
    expect(at(570)).toEqual({ steps: 1, news: 2, fits: true });
  });
  it('then holds back a news item, once the steps are down to one', () => {
    expect(at(569)).toEqual({ steps: 1, news: 1, fits: true });
    expect(at(522)).toEqual({ steps: 1, news: 1, fits: true });
  });
  // Two-line steps and news items of a source line and a two-line headline (56 px), as on the
  // live pages: a held-back news item leaves more room than a step takes.
  const short = (steps: number[]): Partial<FitInput> => ({ steps, news: [56, 56] });
  it('puts a step back into the room a held-back news item leaves', () => {
    // one step and both news items need 400 + 36 + 120 + 28 = 584, 4 px over; with one news
    // item they need 520, which leaves 60 px, and a second step takes 42 (36 and the gap)
    const i = { ...base, ...short([36, 36, 72]), available: 580 };
    expect(fitNeed(i, 1, 2)).toBe(584);
    expect(fitNeed(i, 1, 1)).toBe(520);
    expect(fitNeed(i, 2, 1)).toBe(562);
    expect(fitNeed(i, 3, 1)).toBe(612); // the third step does not fit
    expect(fitCounts(i)).toEqual({ steps: 2, news: 1, fits: true });
  });
  it('shows every step beside one news item when they fit, with no toggle counted', () => {
    // all three steps and one news item need 576 with no toggle (604 with it), in 580
    const i = { ...base, ...short([36, 36, 36]), available: 580 };
    expect(fitNeed(i, 1, 2)).toBe(584);
    expect(fitNeed(i, 3, 1)).toBe(576);
    expect(fitCounts(i)).toEqual({ steps: 3, news: 1, fits: true });
    expect(fitCounts({ ...i, available: 576 })).toEqual({ steps: 3, news: 1, fits: true }); // to the pixel
    expect(fitCounts({ ...i, available: 575 })).toEqual({ steps: 2, news: 1, fits: true }); // 562
  });
  it('holds a news item back only when one step and every news item do not fit', () => {
    // 584 fits one step and both news items: the news stays, though three steps and one news item (576) would fit too
    expect(at(584, short([36, 36, 36]))).toEqual({ steps: 1, news: 2, fits: true });
    expect(at(583, short([36, 36, 36]))).toEqual({ steps: 3, news: 1, fits: true });
  });
  it('shows one step and one news item when even those do not fit, and says so', () => {
    expect(at(521)).toEqual({ steps: 1, news: 1, fits: false });
    expect(at(0)).toEqual({ steps: 1, news: 1, fits: false });
  });
  it('never shows none of what there is', () => {
    expect(at(0, { steps: [54], news: [40] })).toEqual({ steps: 1, news: 1, fits: false });
    expect(at(0, { steps: [54, 54], news: [40] })).toEqual({ steps: 1, news: 1, fits: false });
  });
  it('counts the toggle only when steps are held back', () => {
    // all three steps and no toggle need 662; with the toggle, two steps would need 630
    expect(at(662, { toggle: 100 })).toEqual({ steps: 3, news: 2, fits: true });
    expect(at(661, { toggle: 100 })).toEqual({ steps: 1, news: 2, fits: true }); // 400 + 54 + 88 + 100 = 642
  });
  it('works with no advice or no news', () => {
    expect(at(500, { steps: [] })).toEqual({ steps: 0, news: 2, fits: true });
    expect(at(450, { steps: [] })).toEqual({ steps: 0, news: 1, fits: true });
    expect(at(545, { news: [] })).toEqual({ steps: 2, news: 0, fits: true }); // 400 + 114 + 28
    expect(at(0, { steps: [], news: [] })).toEqual({ steps: 0, news: 0, fits: false });
  });
  it('holds back any number of steps, from the last', () => {
    expect(at(700, { steps: [36, 36, 36, 36, 36] })).toEqual({ steps: 5, news: 2, fits: true }); // 400 + 204 + 88
    expect(at(691, { steps: [36, 36, 36, 36, 36] })).toEqual({ steps: 4, news: 2, fits: true }); // 400 + 162 + 88 + 28
  });
  it('reads nothing from a sheet body that has no height, and leaves its overflow as it was', () => {
    const body = document.createElement('div');
    body.style.overflowY = 'auto';
    expect(measureSheet(body)).toBeNull(); // jsdom lays nothing out
    expect(body.style.overflowY).toBe('auto');
  });
});
