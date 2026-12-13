// SAMPLE DATA for the Executive screen's demo. Nothing in this file comes from the API.
//
// The app does not yet keep a posture history, owners, target dates or status on decisions,
// the score of each kind of risk a month ago, or yearly spend in one currency. Until it does,
// the Executive screen fills those from here, and every caller keeps them apart from the live
// numbers (scores, risks, feeds, routes, suppliers), which always come from the API. Each
// value is deterministic, so the demo and its screenshots look the same on every load.
// Replace these with real data as the API grows; search for `demo.` to find every use.
import type { RiskCategory } from '../../lib/format';

export type Range = 7 | 30 | 90;

/** A small seeded random generator (mulberry32), so the sample series never changes. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How much posture rose over each range, in points (sample). */
export const RISE: Record<Range, number> = { 7: 2, 30: 7, 90: 9 };

/**
 * A 91-day posture series (sample) that ends exactly at today's live posture: flat with some
 * noise for two months, then the rise of the last few weeks. Index 0 is 90 days ago.
 */
export function postureSeries(today: number): number[] {
  const rnd = seeded(65);
  // the offset below today at each anchor (days ago), straight lines between them
  const anchors: [number, number][] = [[90, RISE[90]], [30, RISE[30]], [7, RISE[7]], [0, 0]];
  const below = (d: number) => {
    for (let k = 0; k < anchors.length - 1; k++) {
      const [d0, v0] = anchors[k];
      const [d1, v1] = anchors[k + 1];
      if (d <= d0 && d >= d1) return v1 + ((v0 - v1) * (d - d1)) / (d0 - d1);
    }
    return 0;
  };
  // gentle noise: a smoothed walk, larger in the quiet months, none today
  let walk = 0;
  const out: number[] = [];
  for (let i = 0; i <= 90; i++) {
    const daysAgo = 90 - i;
    walk = walk * 0.7 + (rnd() - 0.5) * (daysAgo > 30 ? 1.6 : 1.0);
    // none on the days the headline compares with, so the line meets the stated change
    const noise = daysAgo === 0 || daysAgo === 7 || daysAgo === 30 || daysAgo === 90 ? 0 : walk * Math.min(1, daysAgo / 3);
    out.push(Math.max(1, Math.min(100, today - below(daysAgo) + noise)));
  }
  return out;
}

/** The change of each kind's highest score over the last 30 days, as a share of today's (sample). */
const KIND_CHANGE: Record<RiskCategory, number> = {
  logistics: 0.32, trade_policy: 0.24, natural_hazard: 0.46, financial: -0.08, sanctions: 0.09,
  geopolitical: 0.14, cyber: 0.05, labour: -0.12, other: 0,
};
/** Each kind's highest score 30 days ago (sample), from today's live one. */
export function kindBefore(c: RiskCategory, today: number): number {
  return Math.max(0, Math.round(today - today * (KIND_CHANGE[c] ?? 0)));
}

export type DecisionStatus = 'not_started' | 'in_progress' | 'in_review';
export type DecisionMeta = { owner: string | null; dueDays: number; status: DecisionStatus; cutShare: number };
/** Owner, target date, status and the share of the spend at risk each decision takes out (sample), by row. */
export const DECISIONS: DecisionMeta[] = [
  { owner: null, dueDays: 7, status: 'not_started', cutShare: 0.22 },
  { owner: 'Mira O.', dueDays: 35, status: 'in_progress', cutShare: 0.17 },
  { owner: 'Jonas K.', dueDays: 33, status: 'in_progress', cutShare: 0.12 },
  { owner: null, dueDays: 5, status: 'not_started', cutShare: 0.08 },
  { owner: 'Priya S.', dueDays: 40, status: 'in_review', cutShare: 0.03 },
];

/** Yearly spend with the suppliers (sample), used when the live spend cannot be added up in one currency. */
export const YEARLY_SPEND = 18_400_000;
