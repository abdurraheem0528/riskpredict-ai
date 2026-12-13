// The Executive screen's numbers, as pure functions (tested in tests/unit/exec.test.ts).
// Live inputs come from the API; anything from ./demo is sample data and is marked so.
import type { Risk } from '../../api/queries';
import { CATEGORY_ORDER, levelOf, type RiskCategory } from '../../lib/format';
import { spendOf } from '../../map/straits';
import * as demo from './demo';

/** Posture: the mean of the five highest open risk scores, rounded (0 with none). Live. */
export function postureOf(stories: readonly Pick<Risk, 'score'>[]): number {
  const top = [...stories].map((s) => s.score).sort((a, b) => b - a).slice(0, 5);
  return top.length ? Math.round(top.reduce((a, b) => a + b, 0) / top.length) : 0;
}

const RANGE_WORD: Record<demo.Range, string> = { 7: 'this week', 30: 'this month', 90: 'in 90 days' };

/** "Posture is 25, up 7 this month." The change comes from the sample trend (demo.RISE). */
export function postureLine(posture: number, range: demo.Range): string {
  const d = posture ? Math.round(posture - Math.max(1, posture - demo.RISE[range])) : 0;
  const change = d === 0 ? 'no change' : `${d > 0 ? 'up' : 'down'} ${Math.abs(d)}`;
  return `Posture is ${posture}, ${change} ${RANGE_WORD[range]}.`;
}

export type KindScore = { c: RiskCategory; score: number; before: number; n: number };
/** Each kind of risk with an open story: its highest score now (live) and 30 days ago (sample). Highest first. */
export function kindScores(stories: readonly Pick<Risk, 'category' | 'score'>[], max = 5): KindScore[] {
  const by = new Map<RiskCategory, { score: number; n: number }>();
  for (const s of stories) {
    const k = by.get(s.category) ?? { score: 0, n: 0 };
    by.set(s.category, { score: Math.max(k.score, s.score), n: k.n + 1 });
  }
  return CATEGORY_ORDER.filter((c) => by.has(c))
    .map((c) => {
      const score = Math.round(by.get(c)!.score);
      return { c, score, before: demo.kindBefore(c, score), n: by.get(c)!.n };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, max);
}

export type Supplier = { id: string; spend: number | null; currency: string | null };
/** Yearly spend with the suppliers: live when every supplier with a spend uses one currency, else the sample. */
export function yearlySpend(suppliers: readonly Supplier[], fallbackCurrency: string): { total: number; currency: string; live: boolean } {
  const withSpend = suppliers.filter((s) => s.spend != null && s.spend > 0);
  const currencies = new Set(withSpend.map((s) => s.currency));
  if (withSpend.length && currencies.size === 1 && !currencies.has(null))
    return { total: withSpend.reduce((a, s) => a + (s.spend ?? 0), 0), currency: [...currencies][0]!, live: true };
  return { total: demo.YEARLY_SPEND, currency: fallbackCurrency, live: false };
}

export type ChokeRow = { id: string; name: string; routes: number; spend: number; score: number | null };
/**
 * The chokepoints the drawn routes pass, with the yearly spend through each and the score of the
 * open risk there. Routes and scores are live; the spend is the yearly spend shared out by the
 * routes through each one (an estimate: the API does not yet tie spend to a route).
 */
export function chokeRows(
  passes: ReadonlyMap<string, readonly string[]>,
  names: ReadonlyMap<string, string>,
  storyAt: ReadonlyMap<string, number>,
  total: number,
): ChokeRow[] {
  const routes = passes.size;
  const by = new Map<string, number>();
  for (const list of passes.values()) for (const c of new Set(list)) by.set(c, (by.get(c) ?? 0) + 1);
  return [...by]
    .map(([id, n]) => ({ id, name: names.get(id) ?? humanize(id), routes: n, spend: routes ? (total * n) / routes : 0, score: storyAt.get(id) ?? null }))
    .sort((a, b) => b.spend - a.spend || (b.score ?? -1) - (a.score ?? -1) || a.name.localeCompare(b.name));
}

/**
 * Spend at risk: each route's share of the yearly spend, weighted by the highest score of an open
 * risk at a chokepoint it passes (score 82 counts 82%). Routes with none count 0.
 */
export function spendAtRisk(passes: ReadonlyMap<string, readonly string[]>, storyAt: ReadonlyMap<string, number>, total: number): number {
  if (!passes.size) return 0;
  const per = total / passes.size;
  let sum = 0;
  for (const list of passes.values()) {
    const worst = Math.max(0, ...list.map((c) => storyAt.get(c) ?? 0));
    sum += (per * worst) / 100;
  }
  return sum;
}

/** Suppliers reached by an open risk, of all suppliers. Live. */
export function suppliersExposed(stories: readonly Pick<Risk, 'entity' | 'story'>[], supplierIds: ReadonlySet<string>): number {
  const hit = new Set<string>();
  for (const s of stories) for (const e of [s.entity, ...s.story.entities]) if (supplierIds.has(e.id)) hit.add(e.id);
  return hit.size;
}

/** The first sentence of a risk's advice: the decision it asks for. */
export function firstStep(advice: string | null | undefined): string | null {
  const t = advice?.trim();
  if (!t) return null;
  const line = t.split('\n').map((s) => s.trim()).find(Boolean) ?? t;
  const m = line.match(/^.+?[.!?](?=\s|$)/);
  return (m ? m[0] : line).replace(/\s+/g, ' ');
}

/** "$15.4M", "€840K": compact money in its own currency. */
export function money(n: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency, notation: 'compact', minimumFractionDigits: n >= 1e6 ? 1 : 0, maximumFractionDigits: 1 }).format(n);
  } catch {
    return `${new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n)} ${currency}`;
  }
}

/** "12 s", "8 min", "3 h", "2 d": how long ago, short, for the feed and the feeds list. */
export function shortAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'never';
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.max(1, Math.round(s))} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
}

export const levelWord = (score: number) => ({ low: 'Low', med: 'Medium', high: 'High', crit: 'Critical' })[levelOf(score)];

export const humanize = (id: string) =>
  id.split('_').map((w, i) => (i === 0 || !['of', 'el', 'the'].includes(w) ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');

export { spendOf };
