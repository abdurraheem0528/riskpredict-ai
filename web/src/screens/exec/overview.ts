// The executive Overview's numbers and sentences, as pure functions (tests/unit/exec.test.ts).
// Live from the API: today's score (the mean of the five highest risks), the risks and their
// places. Sample, from ./demo, until the API keeps them: the past 90 days of the score and
// the forecast drift. The Overview says which is which in its footnote.
import type { Risk } from '../../api/queries';
import { levelOf, type Level, type RiskCategory } from '../../lib/format';
import { rowPlace } from '../../ui/rows';
import * as demo from './demo';

export const HIGH = 60;
export const CRITICAL = 80;
export const DAY = 86_400_000;

export type Band = { mid: number; lo80: number; hi80: number; lo95: number; hi95: number };

const clamp = (v: number) => Math.max(1, Math.min(99, v));

/** The forecast for each of the next `days` days (index 0 is today), with 80% and 95% bands. Sample drift. */
export function forecast(today: number, days = 90): Band[] {
  const drift = today === 0 ? 0 : Math.min(2.2, demo.RISE[30] * 0.22) * (today >= 75 ? 0.45 : 0.85);
  const out: Band[] = [];
  for (let d = 0; d <= days; d++) {
    const m = d / 30;
    const mid = clamp(today + drift * Math.sqrt(m) * 2.6);
    const s80 = d === 0 ? 0 : 2.6 * Math.sqrt(m) + m * 0.45;
    const s95 = d === 0 ? 0 : 4.2 * Math.sqrt(m) + m * 0.8;
    out.push({ mid, lo80: clamp(mid - s80), hi80: clamp(mid + s80), lo95: clamp(mid - s95), hi95: clamp(mid + s95) });
  }
  return out;
}

/** Days ago that the series last rose through `limit` and stayed above it, or null. Index 0 is the oldest day. */
export function crossedAgo(series: readonly number[], limit: number): number | null {
  const last = series.length - 1;
  if (last < 1 || !(series[last] >= limit)) return null;
  for (let i = last; i > 0; i--) if (series[i - 1] < limit) return last - i;
  return null;
}

export type Driver = { risk: Risk; points: number };
/**
 * What the score is made of. The score is the mean of the five highest risks, so each adds a
 * fifth of its own score. The first three are named; the rest are summed so the parts add up
 * to the score exactly.
 */
export function drivers(stories: readonly Risk[], score: number, named = 3): { named: Driver[]; rest: number; restCount: number } {
  const top = [...stories].sort((a, b) => b.score - a.score).slice(0, 5);
  const list = top.slice(0, named).map((risk) => ({ risk, points: Math.round(risk.score / 5) }));
  const sum = list.reduce((n, d) => n + d.points, 0);
  return { named: list, rest: Math.max(0, score - sum), restCount: Math.max(0, top.length - list.length) };
}

const month = (d: Date) => new Intl.DateTimeFormat('en-GB', { month: 'long' }).format(d);
export const shortDate = (d: Date) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(d);
export const longDate = (d: Date) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' }).format(d);
const LEVEL_WORD: Record<Level, string> = { low: 'low', med: 'medium', high: 'high', crit: 'critical' };

/** The one sentence that answers "where do we stand": the crossing, the cause, the likely range. */
export function summary(score: number, series: readonly number[], end: Band, top: Risk | undefined, now: Date, horizonDays = 90): string {
  if (!top || score === 0) return 'No open risk touches your suppliers right now.';
  const cause = rowPlace(top);
  const limit = score >= CRITICAL ? CRITICAL : score >= HIGH ? HIGH : null;
  const ago = limit == null ? null : crossedAgo(series, limit);
  const lead = limit != null && ago != null && ago > 0
    ? `Risk crossed the ${limit === CRITICAL ? 'Critical' : 'High'} limit on ${shortDate(new Date(now.getTime() - ago * DAY))}, mostly from ${cause}.`
    : `Risk is ${LEVEL_WORD[levelOf(score)]}, mostly from ${cause}.`;
  const by = month(new Date(now.getTime() + horizonDays * DAY));
  const lo = Math.round(end.lo80);
  const hi = Math.round(end.hi80);
  let tail = `By ${by} it is likely between ${lo} and ${hi}.`;
  if (score < CRITICAL) {
    if (hi >= CRITICAL) tail = `By ${by} it is likely between ${lo} and ${hi}, so it could reach Critical.`;
    else if (end.hi95 >= CRITICAL) tail = `By ${by} it is likely between ${lo} and ${hi}, the top of that just under the Critical limit of ${CRITICAL}. There is about a 1 in 20 chance it reaches Critical.`;
  }
  return `${lead} ${tail}`;
}

/** "Up 2 in 30 days, worse" from the series (sample past, live today). Higher risk is worse. */
export function change30(series: readonly number[]): { d: number; text: string } {
  const last = series.length - 1;
  if (last < 1) return { d: 0, text: 'No history yet' };
  const span = Math.min(30, last);
  const d = Math.round(series[last] - series[last - span]);
  const when = span >= 30 ? 'in 30 days' : span === 1 ? 'since yesterday' : `in ${span} days`;
  if (d === 0) return { d, text: `No change ${when}` };
  return { d, text: `${d > 0 ? 'Up' : 'Down'} ${Math.abs(d)} ${when}, ${d > 0 ? 'worse' : 'better'}` };
}

/** Counts of risks by level, for "1 Critical, 2 High, 15 lower". */
export function levelCounts(stories: readonly Pick<Risk, 'score'>[]): Record<Level, number> {
  const out: Record<Level, number> = { low: 0, med: 0, high: 0, crit: 0 };
  for (const s of stories) out[levelOf(s.score)] += 1;
  return out;
}

export function levelCountText(c: Record<Level, number>): string {
  const parts: string[] = [];
  if (c.crit) parts.push(`${c.crit} Critical`);
  if (c.high) parts.push(`${c.high} High`);
  const lower = c.med + c.low;
  if (lower) parts.push(`${lower} ${parts.length ? 'lower' : lower === 1 ? 'Medium or Low' : 'Medium or Low'}`);
  return parts.join(', ') || 'None open';
}

/** The past 90 days (sample) ending at today's live score. Index 0 is 90 days ago. */
export const pastSeries = (score: number) => demo.postureSeries(score);

/** Sample model confidence until the API reports it. */
export const ACCURACY = 86;
export const HELD_UP = { share: 84, of: 25, worked: 21 };
export const DECISION_SAMPLE_NOTE = 'Exposure reductions, owners, due dates, and past success rates are sample values. Decisions are saved in this browser.';

// --- decisions -------------------------------------------------------------------------------
// The API does not store executive decisions yet (an executive's writes are refused), so the
// Overview keeps them in this browser. Each is keyed by workspace and risk.

export type DecisionState = { status: 'accepted' | 'declined'; at: number; reason?: string };
export const UNDO_MS = DAY;
const key = (ws: string) => `rp.decisions.${ws}`;

export function readDecisions(ws: string): Record<string, DecisionState> {
  try {
    const raw = localStorage.getItem(key(ws));
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === 'object' ? (v as Record<string, DecisionState>) : {};
  } catch {
    return {};
  }
}

export function writeDecisions(ws: string, all: Record<string, DecisionState>): boolean {
  try {
    localStorage.setItem(key(ws), JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

export const canUndo = (d: DecisionState | undefined, now: number) => !!d && now - d.at < UNDO_MS;

// --- figures (the same formulas as the Executive brief) --------------------------------------

const OP: ReadonlySet<RiskCategory> = new Set(['logistics', 'natural_hazard', 'labour', 'cyber']);
const REP: ReadonlySet<RiskCategory> = new Set(['sanctions', 'geopolitical', 'trade_policy', 'cyber', 'labour']);
const meanTop = (xs: readonly Pick<Risk, 'score'>[]) => {
  const top = xs.map((s) => s.score).sort((a, b) => b - a).slice(0, 5);
  return top.length ? Math.round(top.reduce((a, b) => a + b, 0) / top.length) : 0;
};

/** Share of operations at risk: operational risks weighted with the share of suppliers exposed. */
export function operationsAtRisk(stories: readonly Pick<Risk, 'category' | 'score'>[], suppliers: number, exposed: number): number {
  if (!stories.length) return 0;
  const op = meanTop(stories.filter((r) => OP.has(r.category)));
  const ratio = suppliers ? (exposed / suppliers) * 100 : 0;
  return Math.max(0, Math.min(100, Math.round(op * 0.65 + ratio * 0.35)));
}

/** Reputation risk, 0 to 100: risks that reach the press and regulators, with the overall score. */
export function reputationIndex(stories: readonly Pick<Risk, 'category' | 'score'>[], score: number): number {
  if (!stories.length) return 0;
  const reps = stories.filter((r) => REP.has(r.category));
  const rep = reps.length ? meanTop(reps) : Math.round(score * 0.55);
  return Math.max(0, Math.min(100, Math.round(rep * 0.75 + score * 0.25)));
}

/** The past series cut to the days the workspace has existed: ends with today, length min(ageDays, full - 1) + 1. */
export function trimPast(series: readonly number[], ageDays: number): number[] {
  if (!series.length) return [];
  const days = Math.max(0, Math.min(Math.floor(Number.isFinite(ageDays) ? ageDays : 0), series.length - 1));
  return series.slice(series.length - 1 - days);
}

/** Whole days since an ISO date-time (0 if missing, invalid or in the future). */
export function ageInDays(createdAt: string | null | undefined, now: number): number {
  const t = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / DAY)) : 0;
}
