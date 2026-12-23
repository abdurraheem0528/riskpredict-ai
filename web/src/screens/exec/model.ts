// The Executive screen's numbers, as pure functions (tested in tests/unit/exec.test.ts).
// Live inputs come from the API; anything from ./demo is sample data and is marked so.
import type { Risk } from '../../api/queries';
import { CATEGORY_ORDER, hazardName, kindWord, levelOf, listWords, placeWords, type EntityKind, type RiskCategory } from '../../lib/format';
import { spendOf } from '../../map/straits';
import * as demo from './demo';

/** Posture: the mean of the five highest open risk scores, rounded (0 with none). Live. */
export function postureOf(stories: readonly Pick<Risk, 'score'>[]): number {
  const top = [...stories].map((s) => s.score).sort((a, b) => b - a).slice(0, 5);
  return top.length ? Math.round(top.reduce((a, b) => a + b, 0) / top.length) : 0;
}

const RANGE_WORD: Record<demo.Range, string> = { 7: 'this week', 30: 'this month', 90: 'in 90 days' };

/** "Overall risk is 25 of 100, up 7 this month." The change comes from the sample trend (demo.RISE). */
export function postureLine(posture: number, range: demo.Range): string {
  const d = posture ? Math.round(posture - Math.max(1, posture - demo.RISE[range])) : 0;
  const change = d === 0 ? 'no change' : `${d > 0 ? 'up' : 'down'} ${Math.abs(d)}`;
  return `Overall risk is ${posture} of 100, ${change} ${RANGE_WORD[range]}.`;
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
export type YearlySpend = { total: number; currency: string; live: boolean; counted: number; known: number };
/**
 * Yearly spend with the suppliers, always from their own rows. Amounts in different currencies are never added
 * together: the currency most suppliers are paid in counts (`counted` of the `known` suppliers with a spend).
 * With no usable amount the total is 0 and `live` is false; no figure is made up.
 */
export function yearlySpend(suppliers: readonly Supplier[], fallbackCurrency: string): YearlySpend {
  const withSpend = suppliers.filter((s) => s.spend != null && s.spend > 0);
  const by = new Map<string, { total: number; n: number }>();
  for (const s of withSpend) {
    if (!s.currency) continue;
    const row = by.get(s.currency) ?? { total: 0, n: 0 };
    by.set(s.currency, { total: row.total + s.spend!, n: row.n + 1 });
  }
  const [main] = [...by].sort(([a, x], [b, y]) => y.n - x.n || y.total - x.total || a.localeCompare(b));
  if (!main) return { total: 0, currency: fallbackCurrency, live: false, counted: 0, known: withSpend.length };
  return { total: main[1].total, currency: main[0], live: true, counted: main[1].n, known: withSpend.length };
}

/** The line under "Money at risk": what the amount is a share of, or what is missing. */
export function spendNote(spend: YearlySpend, atRisk: number): string {
  if (!spend.live) return spend.known ? 'Add a currency to your suppliers’ spend' : 'Add annual spend to your suppliers';
  if (!(atRisk > 0)) return 'No risk touches a supplier with spend yet';
  const share = Math.round((atRisk / spend.total) * 100);
  const part = spend.counted < spend.known ? `, ${spend.counted} of ${spend.known} suppliers` : '';
  return `${share < 1 ? 'Under 1' : share}% of ${money(spend.total, spend.currency)} yearly spend${part}`;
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

/**
 * Estimate of yearly spend at risk from the suppliers themselves: each supplier an open risk touches
 * (as in suppliersExposed) counts its yearly spend times the worst score among the risks touching it.
 * Suppliers with no spend, or a currency other than `currency`, are skipped.
 */
export function spendAtRiskBySupplier(
  stories: readonly Pick<Risk, 'entity' | 'story' | 'score'>[],
  suppliers: readonly Supplier[],
  currency: string,
): number {
  const worst = new Map<string, number>();
  for (const s of stories) for (const e of [s.entity, ...s.story.entities]) worst.set(e.id, Math.max(worst.get(e.id) ?? 0, s.score));
  let sum = 0;
  for (const sup of suppliers) {
    const w = worst.get(sup.id);
    if (w == null || sup.spend == null || !(sup.spend > 0) || sup.currency !== currency) continue;
    sum += (sup.spend * w) / 100;
  }
  return sum;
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

// --- each risk as a statement to an executive -----------------------------------------------
// The Risk manager shows the reports behind a risk; the Executive screen says what the risk
// means for the business: what could go wrong, what it reaches, what that is worth a year and
// the one thing to do about it. Built from the live risk; the wording is fixed by kind of risk.

type StoryRisk = Pick<Risk, 'category' | 'where' | 'entity' | 'lead' | 'title' | 'score' | 'story'>;
type Named = { name: string; kind?: EntityKind | null };

/** The entities a story reaches: the row's own first, then the rest of the story, each once. */
function reached(r: StoryRisk): Named[] {
  const seen = new Set<string>();
  const out: Named[] = [];
  for (const e of [r.entity, ...r.story.entities]) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push({ name: e.name, kind: e.kind ?? null });
  }
  return out;
}

/** The suppliers a story reaches (all kinds when it reaches none), up to `max` names. */
function namesOf(r: StoryRisk, max = 2): string[] {
  const all = reached(r);
  const sup = all.filter((e) => e.kind === 'supplier');
  return (sup.length ? sup : all).slice(0, max).map((e) => e.name);
}

/** "Formosa Microcircuits", "Hanbit Display and 6 other suppliers": who to call. */
export function whoWords(r: StoryRisk): string {
  const all = reached(r);
  const sup = all.filter((e) => e.kind === 'supplier');
  const pool = sup.length ? sup : all;
  const total = sup.length ? Math.max(sup.length, r.story.kind_counts?.supplier ?? 0) : Math.max(all.length, r.story.entity_count ?? 0);
  if (!pool.length) return 'the suppliers involved';
  if (total <= 2) return listWords(pool.slice(0, 2).map((e) => e.name));
  const rest = total - 1;
  if (sup.length) return `${pool[0].name} and ${rest} other ${kindWord('supplier', rest)}`;
  return `${pool[0].name} and ${rest} ${rest === 1 ? 'other' : 'others'}`;
}

/** "8 routes and 7 suppliers", "your Eindhoven plant": what the risk reaches, in a phrase. */
export function reachWords(r: StoryRisk): string {
  const counts = r.story.kind_counts ?? {};
  const kinds = Object.entries(counts).filter(([, n]) => n > 0) as [EntityKind, number][];
  if (!kinds.length || (kinds.length === 1 && kinds[0][1] === 1)) return namesOf(r, 1)[0] ?? 'one of your sites';
  const order: EntityKind[] = ['supplier', 'site', 'route', 'customer'];
  kinds.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  return listWords(kinds.map(([k, n]) => `${n} ${kindWord(k, n)}`));
}

const where = (r: StoryRisk, country: (iso3: string) => string) => (r.where ? placeWords(r.where, country) : null);
const CURRENCY_WORDS: Record<string, string> = {
  TWD: 'Taiwan dollar', CNY: 'Chinese yuan', JPY: 'yen', KRW: 'won', EUR: 'euro', USD: 'US dollar', GBP: 'pound',
  INR: 'rupee', MYR: 'ringgit', VND: 'dong', THB: 'baht', SGD: 'Singapore dollar', PKR: 'Pakistani rupee', MXN: 'peso',
};
/** "EUR/TWD" → "Taiwan dollar": the currency the business pays in, in words. */
const ccy = (pair: string) => {
  const c = pair.split('/').pop() ?? pair;
  return CURRENCY_WORDS[c] ?? c;
};
const buysThere = (r: StoryRisk) => reached(r).some((e) => e.kind === 'supplier');

/**
 * What could go wrong, to the business, in one sentence: "Shipments through Bab el-Mandeb may
 * be delayed or rerouted." Never a news headline.
 */
export function riskStatement(r: StoryRisk, country: (iso3: string) => string = (c) => c): string {
  const at = where(r, country);
  const mt = r.where?.match_type;
  const who = namesOf(r, 1)[0];
  switch (r.category) {
    case 'logistics':
      if (mt === 'chokepoint') return `Shipments through ${at} may be delayed or rerouted.`;
      if (mt === 'port') return `Goods moving through ${at} may be held up.`;
      if (at) return `Shipments to and from ${at} may be held up.`;
      break;
    case 'trade_policy':
      if (at) return buysThere(r) ? `New trade rules in ${at} could block or delay parts you buy there.` : `New trade rules in ${at} could hold up goods at ${/^\d/.test(reachWords(r)) ? 'your ' : ''}${reachWords(r)}.`;
      break;
    case 'sanctions':
      if (mt === 'sanctions_name') return `${r.where!.label} is on a sanctions list, so paying them could break the law.`;
      if (at) return `Sanctions in ${at} could stop you buying from suppliers there.`;
      break;
    case 'cyber':
      if (mt === 'software') return `A flaw in ${r.where!.label} could let attackers into your systems.`;
      if (at) return `Cyber attacks in ${at} could stop suppliers there from working.`;
      break;
    case 'geopolitical':
      if (mt === 'chokepoint') return `Conflict near ${at} could close the route your goods take.`;
      if (at) return `Tension in ${at} could cut off the supply you get from there.`;
      break;
    case 'natural_hazard': {
      const what = hazardName(r.lead?.type);
      const place = mt === 'geo_radius' ? `near ${r.entity.city || r.where!.label}` : mt === 'country' ? `in ${at}` : `near ${at}`;
      if (at || mt === 'geo_radius') return `${/^[AEIOU]/.test(what) ? 'An' : 'A'} ${what.toLowerCase()} ${place} could stop work${who ? ` at ${who}` : ''}.`;
      break;
    }
    case 'labour':
      if (at) return `Strikes in ${at} could stop deliveries.`;
      break;
    case 'financial':
      if (mt === 'currency') return `A swing in the ${ccy(r.where!.match_value)} could raise what you pay suppliers.`;
      break;
  }
  return `${r.title.replace(/\.$/, '')}.`;
}

/**
 * The one thing to do, worded for this risk and the names it reaches. Each kind of risk asks
 * for a different step, so five risks never read as one sentence five times.
 */
export function riskAction(r: StoryRisk, country: (iso3: string) => string = (c) => c): string {
  const at = where(r, country);
  const mt = r.where?.match_type;
  const who = whoWords(r);
  switch (r.category) {
    case 'logistics':
      if (mt === 'chokepoint') return `Check how many weeks of stock you hold from ${who}, and ask your forwarder for a route that avoids ${at}.`;
      if (mt === 'port') return `Ask your forwarder whether goods from ${who} can leave from another port.`;
      return `Confirm ship dates with ${who} and hold extra stock until they firm up.`;
    case 'trade_policy':
      if (!buysThere(r)) return `Ask your customs broker which goods at ${who} the new rules cover, and how long clearance will take.`;
      return `Check whether parts from ${who} fall under the new rules, and line up a second source.`;
    case 'sanctions':
      if (mt === 'sanctions_name') return `Hold payments to ${r.where!.label} until your legal team clears them.`;
      return `Screen ${who} and their owners against the latest sanctions lists before the next payment.`;
    case 'cyber':
      if (mt === 'software') return `Ask IT whether you run ${r.where!.label} and to patch it this week.`;
      return `Ask ${who} to confirm their systems are running and how they would ship if attacked.`;
    case 'geopolitical':
      return `List the parts only ${who} can make, and qualify a second source outside ${at ?? 'the region'}.`;
    case 'natural_hazard':
      return `Ask ${who} whether the site is damaged and when it can ship again.`;
    case 'labour':
      return `Bring forward urgent orders from ${who}, or book another carrier before the strike.`;
    case 'financial':
      return mt === 'currency' ? `Ask finance whether to hedge next quarter’s payments in the ${ccy(r.where!.match_value)}.` : 'Ask finance how this changes what you pay suppliers.';
    default:
      return `Ask ${who} how they are affected and when they expect to know more.`;
  }
}

/**
 * The step to show for a risk: the engine's advice when a model wrote it and no other row says
 * the same, else the worded step above. `taken` holds the steps already shown.
 */
export function chooseStep(r: StoryRisk, advice: { text: string; source: string } | null | undefined, taken: ReadonlySet<string>, country?: (iso3: string) => string): string {
  const own = advice?.source === 'groq' ? firstStep(advice.text) : null;
  if (own && !taken.has(own)) return own;
  return riskAction(r, country);
}

/** Yearly spend with the suppliers a story reaches, when they share one currency; else null. */
export function storySpend(r: Pick<Risk, 'entity' | 'story'>, spendBy: ReadonlyMap<string, { spend: number | null; currency: string | null }>): { total: number; currency: string } | null {
  const ids = new Set([r.entity.id, ...r.story.entities.map((e) => e.id)]);
  let total = 0;
  const cur = new Set<string | null>();
  for (const id of ids) {
    const s = spendBy.get(id);
    if (s?.spend && s.spend > 0) {
      total += s.spend;
      cur.add(s.currency);
    }
  }
  if (!total || cur.size !== 1 || cur.has(null)) return null;
  return { total, currency: [...cur][0]! };
}

export { spendOf };
