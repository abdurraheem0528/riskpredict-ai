// The Executive screen: the same workspace as the Risk manager, read as one page of cards.
// It speaks of risks to the business, not of news: each risk is a sentence on what could go
// wrong, what it reaches, what that is worth a year and the one thing to do (exec/model.ts).
// Left: where things stand (overall risk and its trend, four figures) and a way to ask, which
// stays in view. Middle: the biggest risk, the decisions the top risks call for, the score of
// each kind of risk, the chokepoints the routes pass with the spend through each, business
// impact indicators, an interactive 5x5 risk heatmap, and a 3M/6M/12M predictive forecast.
// Right: the risks to the business, newest first, and the data feeds behind them.
//
// Live from the API: every risk, score, feed, route, supplier and the advice behind each
// decision. Sample, from ./exec/demo (the API has none yet): the posture trend, each kind's
// score a month ago, owners, target dates and status on decisions, and spend where it cannot
// be added up in one currency. The page says so in its footnote.
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import {
  prefetchRiskDetail, riskDetailQuery, useAlerts, useDisruptions, useEntities, useFeedHealth, useMapEntities, useRiskSummary, useRisks,
  type Risk, type RiskDetail, type S,
} from '../api/queries';
import { useSession } from '../app/Session';
import { Link, navigate } from '../lib/router';
import { CATEGORIES, CATEGORY_ORDER, LEVELS, feedName, fmtDate, fmtInt, levelOf, outOf5, plural, scoreText, type Level, type RiskCategory } from '../lib/format';
import { isLive } from '../lib/feeds';
import { motionOff } from '../lib/motion';
import { rowPlace, rowReason } from '../ui/rows';
import { countryName } from '../map/geo';
import { Icon } from '../ui/Icon';
import { useChokepoints } from '../map/Chokepoints';
import { useLanes } from '../map/lanes';
import { useGazetteer } from '../map/data';
import { ErrorState, ScorePill } from '../ui/parts';
import { CountUp } from '../live/CountUp';
import { useNow } from '../live/LiveDot';
import { useListMotion } from '../live/presence';
import * as demo from './exec/demo';
import {
  chokeRows, chooseStep, kindScores, levelWord, money, postureLine, postureOf, reachWords, riskStatement, shortAgo, spendAtRisk, spendOf,
  storySpend, suppliersExposed, yearlySpend,
} from './exec/model';
import { Ring, RiskFeedRow, riskSpendByEntity, type SpendBy } from './RiskFeed';
import './exec/exec.css';
import { ShareButton, ExportButton } from '../app/TopBar';
import { Glyph } from './exec/Frame';

type Alert = S['Alert'];
type ForecastHorizon = 3 | 6 | 12;
const FEED_ROWS = 8;

const LIKELIHOOD_LABELS = ['Rare', 'Unlikely', 'Possible', 'Likely', 'Almost certain'] as const;
const IMPACT_LABELS = ['Negligible', 'Minor', 'Moderate', 'Major', 'Severe'] as const;
const OP_CATEGORIES: ReadonlySet<RiskCategory> = new Set(['logistics', 'natural_hazard', 'labour', 'cyber']);
const REP_CATEGORIES: ReadonlySet<RiskCategory> = new Set(['sanctions', 'geopolitical', 'trade_policy', 'cyber', 'labour']);

// --- kept from the first Executive brief (tests/unit/lib.test.ts) ---------------------------

/** One sentence on how many risks touch the business and the most serious one. */
export function headline(stories: number, top: Pick<Risk, 'score'> | undefined, place: string | undefined): { lead: string; detail: string | null } {
  if (!stories || !top) return { lead: 'Nothing touches your business right now.', detail: null };
  const lead = `${fmtInt(stories)} ${stories === 1 ? 'risk touches' : 'risks touch'} your business.`;
  const lvl = levelOf(top.score);
  if (lvl === 'low') return { lead, detail: `All are low. The highest scores ${scoreText(top.score)} of 100.` };
  return { lead, detail: `The most serious is ${place ?? 'one risk'}, ${LEVELS[lvl].name.toLowerCase()} at ${scoreText(top.score)}.` };
}

/** Per kind of risk: how many items, and the level of the highest one. Highest first. */
export function byKind(counts: Partial<Record<string, number>> | undefined, stories: readonly Pick<Risk, 'category' | 'score'>[]) {
  const max = new Map<string, number>();
  for (const r of stories) max.set(r.category, Math.max(max.get(r.category) ?? 0, r.score));
  return CATEGORY_ORDER.filter((c) => (counts?.[c] ?? 0) > 0)
    .map((c) => ({ c, n: counts?.[c] ?? 0, top: max.get(c) ?? null }))
    .sort((a, b) => (b.top ?? -1) - (a.top ?? -1) || b.n - a.n);
}

// --- forecast & CSV helpers -----------------------------------------------------------------

type ForecastPoint = {
  month: number;
  label: string;
  mid: number;
  lo80: number;
  hi80: number;
  lo95: number;
  hi95: number;
};

function clampScore(v: number): number {
  return Math.max(1, Math.min(99, Math.round(v * 10) / 10));
}

/** Smooth 3M / 6M / 12M projection from today's live posture with 80% and 95% confidence bands. */
function buildForecast(todayScore: number, horizon: ForecastHorizon): ForecastPoint[] {
  const driftPerMonth = todayScore === 0 ? 0 : Math.min(2.2, demo.RISE[30] * 0.22);
  const nowDate = new Date();
  const points: ForecastPoint[] = [];
  for (let m = 0; m <= horizon; m++) {
    const dt = new Date(nowDate.getFullYear(), nowDate.getMonth() + m, 1);
    const label = m === 0 ? 'Today' : new Intl.DateTimeFormat('en-GB', { month: 'short', year: horizon === 12 ? '2-digit' : undefined }).format(dt);
    // Damped momentum toward medium-term equilibrium
    const dampedGrowth = driftPerMonth * Math.sqrt(m) * (todayScore >= 75 ? 0.45 : 0.85);
    const mid = clampScore(todayScore + dampedGrowth);
    const spread80 = m === 0 ? 0 : 2.6 * Math.sqrt(m) + m * 0.45;
    const spread95 = m === 0 ? 0 : 4.2 * Math.sqrt(m) + m * 0.8;
    points.push({
      month: m,
      label,
      mid,
      lo80: clampScore(mid - spread80),
      hi80: clampScore(mid + spread80),
      lo95: clampScore(mid - spread95),
      hi95: clampScore(mid + spread95),
    });
  }
  return points;
}

function csvCell(v: unknown): string {
  const s = v == null ? '' : String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function downloadCsv(filename: string, rows: readonly (readonly unknown[])[]) {
  const csv = rows.map((r) => r.map(csvCell).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// --- small parts ----------------------------------------------------------------------------

function Delta({ d, flat = 'no change' }: { d: number; flat?: string }) {
  if (d === 0) return <span className="xdelta flat">{flat}</span>;
  return (
    <span className={`xdelta ${d > 0 ? 'up' : 'down'}`}>
      <Icon name={d > 0 ? 'up' : 'down'} size={11} stroke={2.25} />
      <span className="tnum">{Math.abs(d)}</span>
    </span>
  );
}

function Card({ id, title, aside, children, className = '' }: { id: string; title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`xcard ${className}`} aria-labelledby={id}>
      <header className="xch">
        <h2 id={id}>{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

/** The posture trend: a line over the range, today's point labelled. The series is sample data. */
function Trend({ series, range, today }: { series: readonly number[]; range: demo.Range; today: number }) {
  const vals = series.slice(series.length - 1 - range);
  const lo = Math.max(0, Math.floor((Math.min(...vals) - 6) / 10) * 10);
  const hi = Math.min(100, Math.ceil((Math.max(...vals) + 6) / 10) * 10);
  const W = 100;
  const H = 100;
  const x = (i: number) => (i / (vals.length - 1)) * W;
  const y = (v: number) => H - ((v - lo) / (hi - lo || 1)) * H;
  const d = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)},${y(v).toFixed(2)}`).join('');
  const area = `${d}L${W},${H}L0,${H}Z`;
  const ticks = [hi, Math.round((hi + lo) / 2), lo];
  const start = new Date(Date.now() - range * 86_400_000);
  const ty = (y(vals[vals.length - 1]) / H) * 100;
  return (
    <figure className="xtrend" aria-label={`Posture over the last ${range} days, from ${Math.round(vals[0])} to ${today}`}>
      <div className="xt-plot">
        <div className="xt-grid" aria-hidden="true">
          {ticks.map((t) => <span key={t} className="tnum">{t}</span>)}
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="xt-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="currentColor" stopOpacity="0.16" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={area} fill="url(#xt-fill)" className="xt-area" />
          <path d={d} className="xt-line" pathLength={1} vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="xt-today" style={{ top: `${ty}%` }}>
          <i aria-hidden="true" />
          <b className="tnum">{today} today</b>
        </span>
      </div>
      <figcaption className="xt-x tnum">
        <span>{fmtDate(start)}</span>
        <span>Today</span>
      </figcaption>
    </figure>
  );
}

/** Predictive Risk Forecast chart with shaded 80% and 95% confidence bands (User Story 3.5). */
function ForecastChart({ points, horizon }: { points: readonly ForecastPoint[]; horizon: ForecastHorizon }) {
  const W = 320;
  const H = 140;
  const x = (i: number) => (points.length <= 1 ? 0 : (i / (points.length - 1)) * W);
  const y = (v: number) => H - (v / 100) * H;

  const linePath = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.mid).toFixed(1)}`).join(' ');
  const band95 = [
    ...points.map((p, i) => `${x(i).toFixed(1)},${y(p.hi95).toFixed(1)}`),
    ...[...points].reverse().map((p, ri) => `${x(points.length - 1 - ri).toFixed(1)},${y(p.lo95).toFixed(1)}`),
  ].join(' ');
  const band80 = [
    ...points.map((p, i) => `${x(i).toFixed(1)},${y(p.hi80).toFixed(1)}`),
    ...[...points].reverse().map((p, ri) => `${x(points.length - 1 - ri).toFixed(1)},${y(p.lo80).toFixed(1)}`),
  ].join(' ');

  const end = points[points.length - 1];
  const midIdx = Math.floor((points.length - 1) / 2);

  return (
    <div className="xforecast-wrap">
      <figure
        className="xtrend"
        aria-label={`${horizon}-month predictive risk forecast ending at ${Math.round(end.mid)} of 100`}
      >
        <div className="xf-plot">
          <div className="xf-grid" aria-hidden="true">
            {[100, 75, 50, 25, 0].map((t) => (
              <span key={t} className="tnum">{t}</span>
            ))}
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
            <line
              x1="0"
              y1={y(60)}
              x2={W}
              y2={y(60)}
              style={{ stroke: 'var(--high-fill)' }}
              strokeOpacity="0.45"
              strokeDasharray="3 4"
              vectorEffect="non-scaling-stroke"
            />
            <polygon points={band95} style={{ fill: 'var(--high-fill)' }} fillOpacity="0.14" />
            <polygon points={band80} style={{ fill: 'var(--high-fill)' }} fillOpacity="0.26" />
            <path
              d={linePath}
              fill="none"
              style={{ stroke: 'var(--ink)' }}
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
            <circle cx={x(points.length - 1)} cy={y(end.mid)} r="3.5" style={{ fill: 'var(--ink)' }} />
          </svg>
        </div>
        <figcaption className="xf-x tnum">
          <span>{points[0]?.label}</span>
          <span>{points[midIdx]?.label}</span>
          <span>{end.label}</span>
        </figcaption>
      </figure>

      <div className="xf-legend">
        <span className="xf-leg-i"><i className="xf-swatch line" aria-hidden="true" />Projected score</span>
        <span className="xf-leg-i"><i className="xf-swatch b80" aria-hidden="true" />80% confidence band</span>
        <span className="xf-leg-i"><i className="xf-swatch b95" aria-hidden="true" />95% confidence band</span>
      </div>

      <dl className="xf-stats">
        <div className="xf-stat">
          <dt>Projected ({horizon}M)</dt>
          <dd className={`tx-${levelOf(end.mid)}`}>{Math.round(end.mid)} of 100</dd>
        </div>
        <div className="xf-stat">
          <dt>80% confidence range</dt>
          <dd>{Math.round(end.lo80)}–{Math.round(end.hi80)}</dd>
        </div>
        <div className="xf-stat">
          <dt>95% confidence range</dt>
          <dd>{Math.round(end.lo95)}–{Math.round(end.hi95)}</dd>
        </div>
      </dl>
    </div>
  );
}

function Kpi({ label, sub, value, delta, tone }: { label: string; sub: ReactNode; value: ReactNode; delta?: ReactNode; tone?: Level }) {
  return (
    <div className="xkpi">
      <div>
        <dt>{label}</dt>
        <dd className="xk-sub">{sub}</dd>
      </div>
      <dd className="xk-v">
        <span className={`xk-n tnum${tone ? ` tx-${tone}` : ''}`}>{value}</span>
        {delta}
      </dd>
    </div>
  );
}

const STATUS_TEXT: Record<demo.DecisionStatus, string> = { not_started: 'Not started', in_progress: 'In progress', in_review: 'In review' };

type Decision = { risk: Risk; step: string; why: string; loading: boolean; meta: demo.DecisionMeta; cut: number; due: Date };

function DecisionRow({ d, currency, onEnter }: { d: Decision; currency: string; onEnter: () => void }) {
  return (
    <Link to={`/risks/${d.risk.id}`} className="xdec" role="row" onPointerEnter={onEnter}>
      <span className="xd-what" role="cell">
        <span className="xd-step">{d.loading ? <span className="sk" style={{ width: '70%', height: 14, display: 'inline-block' }} /> : d.step}</span>
        <span className="xd-src" title={d.why}>
          <span className={`xd-lvl tnum tx-${levelOf(d.risk.score)}`}>{levelWord(d.risk.score)} {scoreText(d.risk.score)}</span> {d.why}
        </span>
      </span>
      <span className="xd-cut tnum" role="cell" data-label="Exposure cut">{money(d.cut, currency)}</span>
      <span className={`xd-own${d.meta.owner ? '' : ' none'}`} role="cell" data-label="Owner">{d.meta.owner ?? 'Unassigned'}</span>
      <span className="xd-due tnum" role="cell" data-label="Target date">{fmtDate(d.due)}</span>
      <span className={`xd-st ${d.meta.status}`} role="cell" data-label="Status"><i aria-hidden="true" />{STATUS_TEXT[d.meta.status]}</span>
    </Link>
  );
}

/** "Critical, rated by AI" / "High, set by you"; null when nobody rated it. */
export function importanceWords(i: Risk['importance'] | undefined): string | null {
  if (!i?.level || i.source === 'default') return null;
  const level = i.level[0].toUpperCase() + i.level.slice(1);
  return `${level}, ${i.source === 'ai' ? 'rated by AI' : 'set by you'}`;
}

/** The biggest risk, said plainly: what could go wrong, how serious, what it reaches and is worth, what to do. */
function TopRisk({ r, step, spendBy, onEnter }: { r: Risk; step: string; spendBy: SpendBy; onEnter: () => void }) {
  const s = storySpend(r, spendBy);
  const lvl = levelOf(r.score);
  const imp = importanceWords(r.importance);
  return (
    <Card id="x-top" title="Biggest risk to your business" className="xtop" aside={<Link to={`/risks/${r.id}`} className="xbtn" onPointerEnter={onEnter}>See why</Link>}>
      <div className="xtp" data-lvl={lvl}>
        <Ring score={r.score} size={64} />
        <div className="xtp-t">
          <p className="xtp-say">{riskStatement(r, countryName)}</p>
          {r.reason && rowReason(r) && <p className="xtp-why"><span>Why it matters to you</span>{r.reason}</p>}
          <dl className="xtp-facts">
            <div><dt>How serious</dt><dd><span className={`tx-${lvl}`}>{levelWord(r.score)}</span>, <span className="tnum">{scoreText(r.score)}</span> of 100</dd></div>
            {imp && <div><dt>How much you rely on {r.entity.name}</dt><dd>{imp}</dd></div>}
            <div><dt>What it reaches</dt><dd>{reachWords(r)}</dd></div>
            {s && <div><dt>Yearly spend with them</dt><dd className="tnum">{money(s.total, s.currency)}</dd></div>}
          </dl>
        </div>
      </div>
      <p className="xtp-do"><span>What to do</span>{step}</p>
    </Card>
  );
}

function Ask({ suggestions }: { suggestions: string[] }) {
  const [text, setText] = useState('');
  const go = (q: string) => {
    const t = q.trim();
    if (t) navigate(`/?ask=${encodeURIComponent(t)}`);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    go(text);
  };
  return (
    <div className="xask">
      <ul className="xa-sug">
        {suggestions.map((s) => (
          <li key={s}>
            <button type="button" className="xa-s" onClick={() => go(s)}>
              <Icon name={/^why/i.test(s) ? 'info' : /what if/i.test(s) ? 'scenarios' : 'live'} size={16} stroke={1.75} />
              {s}
            </button>
          </li>
        ))}
      </ul>
      <form className="xa-box" onSubmit={submit}>
        <input aria-label="Ask about a risk" placeholder="Ask about a risk or what to do" value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} />
        <button type="submit" className="xa-go" aria-label="Ask" disabled={!text.trim()}>
          <Icon name="up" size={16} stroke={2.25} />
        </button>
      </form>
    </div>
  );
}

// --- the page -------------------------------------------------------------------------------

export function Executive() {
  const { workspace } = useSession();
  const ws = workspace.id;
  const qc = useQueryClient();
  useGazetteer();

  const summary = useRiskSummary(ws);
  // The same query as the Risks list's default, so moving between the two views is instant.
  const risks = useRisks(ws, { category: null, sort: '-score', limit: 50, entityId: null, group: 'story' });
  const alerts = useAlerts(ws);
  const entities = useMapEntities(ws);
  const list = useEntities(ws);
  const disruptions = useDisruptions();
  const health = useFeedHealth();
  const lanes = useLanes(entities.data, disruptions.data);
  const chokepoints = useChokepoints();
  const [range, setRange] = useState<demo.Range>(30);
  const [forecastHorizon, setForecastHorizon] = useState<ForecastHorizon>(6);
  const [selectedCell, setSelectedCell] = useState<{ l: number; i: number } | null>(null);

  const stories = useMemo(() => risks.data?.pages.flatMap((p) => p.items) ?? [], [risks.data]);
  const storyCount = summary.data?.story_count ?? stories.length;
  const top = stories[0];

  // posture: live today, sample before
  const posture = postureOf(stories);
  const series = useMemo(() => demo.postureSeries(posture), [posture]);
  const kinds = useMemo(() => kindScores(stories), [stories]);

  // suppliers and spend
  const suppliers = useMemo(
    () => (list.data?.items ?? []).filter((e) => e.kind === 'supplier').map((e) => ({ id: e.id, spend: spendOf(e.exposure.annual_spend), currency: e.exposure.spend_currency ?? null })),
    [list.data],
  );
  const spend = yearlySpend(suppliers, workspace.base_currency || 'USD');
  const spendBy = useMemo(() => riskSpendByEntity(list.data?.items), [list.data]);
  const storyAt = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of stories) if (r.where?.match_type === 'chokepoint') m.set(r.where.match_value, Math.max(m.get(r.where.match_value) ?? 0, r.score));
    return m;
  }, [stories]);
  const names = useMemo(() => new Map(chokepoints.map((c) => [c.id, c.name])), [chokepoints]);
  const chokes = useMemo(() => (lanes ? chokeRows(lanes.passes, names, storyAt, spend.total) : []), [lanes, names, storyAt, spend.total]);
  const atRisk = lanes ? spendAtRisk(lanes.passes, storyAt, spend.total) : 0;
  const supplierIds = useMemo(() => new Set(suppliers.map((s) => s.id)), [suppliers]);
  const exposed = suppliersExposed(stories, supplierIds);

  // Business impact indicators (User Story 3.4)
  const opDisruptionPct = useMemo(() => {
    if (!stories.length) return 0;
    const opRisks = stories.filter((r) => OP_CATEGORIES.has(r.category));
    const opTop = opRisks.length ? postureOf(opRisks) : 0;
    const supRatio = suppliers.length ? (exposed / suppliers.length) * 100 : 0;
    return Math.max(0, Math.min(100, Math.round(opTop * 0.65 + supRatio * 0.35)));
  }, [stories, suppliers.length, exposed]);

  const reputationalIndex = useMemo(() => {
    if (!stories.length) return 0;
    const repRisks = stories.filter((r) => REP_CATEGORIES.has(r.category));
    const repScore = repRisks.length ? postureOf(repRisks) : Math.round(posture * 0.55);
    return Math.max(0, Math.min(100, Math.round(repScore * 0.75 + posture * 0.25)));
  }, [stories, posture]);

  // 5x5 Risk Heatmap buckets (User Story 3.3): likelihood 1..5 x impact 1..5
  const heatmapBuckets = useMemo(() => {
    const m = new Map<string, Risk[]>();
    for (const r of stories) {
      const l = outOf5(r.likelihood);
      const i = outOf5(r.impact);
      const key = `${l}-${i}`;
      const bucket = m.get(key) ?? [];
      bucket.push(r);
      m.set(key, bucket);
    }
    return m;
  }, [stories]);

  const selectedCellRisks = useMemo(() => {
    if (!selectedCell) return [];
    return heatmapBuckets.get(`${selectedCell.l}-${selectedCell.i}`) ?? [];
  }, [heatmapBuckets, selectedCell]);

  // Predictive Risk Forecast (User Story 3.5)
  const forecastPoints = useMemo(() => buildForecast(posture, forecastHorizon), [posture, forecastHorizon]);

  // decisions: the five highest risks, each with one step of its own: the model's advice when it
  // wrote some that no other row repeats, else the step worded for that kind of risk (model.ts)
  const five = stories.slice(0, demo.DECISIONS.length);
  const details = useQueries({ queries: five.map((r) => riskDetailQuery(ws, r.id)) });
  const today = useMemo(() => new Date(), []);
  const taken = new Set<string>();
  const decisions: Decision[] = five.map((r, i) => {
    const meta = demo.DECISIONS[i];
    const det = details[i]?.data as RiskDetail | undefined;
    const step = chooseStep(r, det?.advice, taken, countryName);
    taken.add(step);
    const s = storySpend(r, spendBy);
    return {
      risk: r,
      step,
      why: (rowReason(r) && r.reason) || `${riskStatement(r, countryName).replace(/\.$/, '')}${s ? `, ${money(s.total, s.currency)} a year with them` : ''}.`,
      loading: !!details[i]?.isPending && !det,
      meta,
      cut: atRisk * meta.cutShare,
      due: new Date(today.getTime() + meta.dueDays * 86_400_000),
    };
  });
  const open = decisions.filter((d) => d.meta.status !== 'in_review').length;
  const ownerless = decisions.filter((d) => !d.meta.owner).length;

  // feeds
  const sources = health.data?.sources ?? [];
  const live = sources.filter(isLive);
  const down = sources.filter((s) => !isLive(s));
  const lastAlert: Alert | undefined = alerts.data?.pages[0]?.items[0];
  const now = useNow(summary.data?.last_scored_at ?? lastAlert?.created_at ?? null);
  const feed = stories.slice(0, FEED_ROWS);
  const feedMotion = useListMotion(risks.data ? feed : undefined, (r) => r.id, (r) => [r.id, r.story.key]);

  // the arrival: once per visit, never under reduced motion
  const pageRef = useRef<HTMLDivElement>(null);
  const ready = !summary.isPending && !risks.isPending;
  useEffect(() => {
    const el = pageRef.current;
    if (!ready || !el || motionOff()) return;
    el.classList.add('x-arrive');
    const t = setTimeout(() => el.classList.remove('x-arrive'), 2400);
    return () => clearTimeout(t);
  }, [ready]);

  const topChoke = top?.where?.match_type === 'chokepoint' ? (names.get(top.where.match_value) ?? top.where.label) : null;
  const suggestions = [
    'Brief me on today’s risks',
    ...(top ? [`Why is ${top.where?.label ?? rowPlace(top)} at ${scoreText(top.score)}?`] : []),
    topChoke ? `What if ${topChoke} closes for a month?` : 'What should I do first?',
  ];
  const totalShare = spend.total ? atRisk / spend.total : 0;

  // Executive Summary CSV Export (User Story 3.9)
  const exportExecutiveCsv = () => {
    const dateStamp = new Date().toISOString().slice(0, 10);
    const endPoint = forecastPoints[forecastPoints.length - 1];
    const rows: (readonly unknown[])[] = [
      ['Section', 'Metric / Item', 'Value', 'Detail'],
      ['Note', 'Illustrative values', 'Past scores, forecasts, decision details and expected savings', spend.live ? 'Route spend is estimated' : 'Spend is sample data'],
      ['Summary', 'Workspace', workspace.name, dateStamp],
      ['Summary', 'Overall Risk Posture', `${posture} of 100`, postureLine(posture, range)],
      ['Summary', 'Active Risks', storyCount, `${exposed} of ${suppliers.length} suppliers exposed`],
      ['Impact', 'Financial Exposure', money(atRisk, spend.currency), `${Math.round(totalShare * 100)}% of ${money(spend.total, spend.currency)}/yr`],
      ['Impact', 'Operational Disruption', `${opDisruptionPct}%`, `${exposed} suppliers affected`],
      ['Impact', 'Reputational Risk Index', `${reputationalIndex} of 100`, levelWord(reputationalIndex)],
      [
        'Forecast',
        `${forecastHorizon}M Projected Score`,
        Math.round(endPoint.mid),
        `80% CI: ${Math.round(endPoint.lo80)}-${Math.round(endPoint.hi80)}; 95% CI: ${Math.round(endPoint.lo95)}-${Math.round(endPoint.hi95)}`,
      ],
      ...decisions.map((d) => [
        'Decision',
        d.step,
        money(d.cut, spend.currency),
        `${levelWord(d.risk.score)} ${scoreText(d.risk.score)} | Owner: ${d.meta.owner ?? 'Unassigned'} | Target: ${fmtDate(d.due)} | ${STATUS_TEXT[d.meta.status]}`,
      ]),
      ...kinds.map((k) => [
        'Category Score',
        CATEGORIES[k.c as RiskCategory].name,
        k.score,
        `Prior 30d: ${k.before}`,
      ]),
      ...chokes.slice(0, 6).map((c) => [
        'Chokepoint',
        c.name,
        `${money(c.spend, spend.currency)}/yr`,
        `${plural(c.routes, 'route')}${c.score != null ? ` | Score ${scoreText(c.score)}` : ''}`,
      ]),
    ];
    downloadCsv(`executive-risk-brief-${dateStamp}.csv`, rows);
  };

  if (summary.isError || risks.isError)
    return (
      <div className="xpage" aria-label="Executive brief" role="main">
        <div className="xerr">
          <ErrorState error={summary.error ?? risks.error} retry={() => { void summary.refetch(); void risks.refetch(); }} />
        </div>
      </div>
    );

  return (
    <div className="xpage" ref={pageRef}>
      <div className="ed-title"><h1>Executive brief</h1><span className="ed-badge"><Glyph name="lock" />Read only</span></div>
      <aside className="xrail" aria-label="Executive brief">
        <div className="xr-body">
        <div className="xr-top">
          <span className="xlive"><i aria-hidden="true" />{summary.data?.last_scored_at ? `Live, updated ${shortAgo(summary.data.last_scored_at, now)} ago` : 'Live'}</span>
          <div className="xseg" role="group" aria-label="Trend range">
            {([7, 30, 90] as demo.Range[]).map((r) => (
              <button key={r} type="button" aria-pressed={range === r} className={range === r ? 'on' : undefined} onClick={() => setRange(r)}>{r}d</button>
            ))}
          </div>
        </div>
        <div className="xr-tools">
          <ShareButton /><ExportButton />
          <button type="button" className="xbtn xexport" onClick={exportExecutiveCsv}>
            <Icon name="export" size={13} />
            Export CSV
          </button>
        </div>
        {!ready ? (
          <div className="sk" style={{ height: 96, width: '90%' }} />
        ) : (
          <header className="xhead">
            <h2 className="xh">Risk score over time</h2>
            <p className="xsub">{posture} of 100 today · Earlier scores are illustrative</p>
            <p className="xsub">
              {top ? <>{levelWord(posture)} overall. {plural(storyCount, 'risk')} {storyCount === 1 ? 'reaches' : 'reach'} your business; the biggest is {rowPlace(top).replace(/^./, (c) => c.toLowerCase())}, at <span className={`tnum tx-${levelOf(top.score)}`}>{scoreText(top.score)}</span>.</> : 'Nothing touches your business right now.'}
            </p>
          </header>
        )}
        {ready && <Trend series={series} range={range} today={posture} />}

        <dl className="xkpis">
          <Kpi label="Open decisions" sub={ownerless === 0 ? 'Each has an owner' : ownerless === 1 ? 'One has no owner' : `${ownerless} have no owner`} value={<CountUp value={open} />} />
          <Kpi
            label="Spend at risk"
            sub={`${spend.live ? 'Estimated' : 'Sample'} · ${Math.round(totalShare * 100)}% of ${money(spend.total, spend.currency)}/yr`}
            value={money(atRisk, spend.currency)}
            tone={atRisk && totalShare >= 0.4 ? 'high' : undefined}
          />
          <Kpi label="Suppliers exposed" sub="Reached by an open risk" value={<>{fmtInt(exposed)}<small> of {fmtInt(suppliers.length)}</small></>} />
          <Kpi
            label="Feeds up"
            sub={down.length ? `${feedName(down[0].source)} is ${down[0].status === 'throttled' ? 'paused' : 'down'}` : 'All running'}
            value={sources.length ? <>{fmtInt(live.length)}<small> of {fmtInt(sources.length)}</small></> : '–'}
          />
        </dl>
        </div>

        <div className="xr-ask">
          <Ask suggestions={suggestions} />
        </div>
      </aside>

      {/* middle: by kind, decisions, chokepoints, impact indicators, heatmap, forecast */}
      <main className="xmid">
        {risks.isPending ? (
          <section className="xcard xtop" aria-label="Biggest risk to your business"><div className="sk" style={{ height: 150 }} /></section>
        ) : top && decisions[0] ? (
          <TopRisk r={top} step={decisions[0].step} spendBy={spendBy} onEnter={() => prefetchRiskDetail(qc, ws, top.id)} />
        ) : null}

        <Card
          id="x-dec"
          title="Decisions needed"
          aside={<Link to="/register" className="xbtn">See all risks</Link>}
          className="xdecs"
        >
          <p className="xc-lede">Suggested actions for your highest risks. Savings, owners, dates and status are examples.</p>
          {risks.isPending ? (
            <div className="sk" style={{ height: 200 }} />
          ) : decisions.length === 0 ? (
            <p className="xnone">Nothing needs a decision. New risks are checked as the feeds run.</p>
          ) : (
            <div className="xtable" role="table" aria-label="Decisions needed">
              <div className="xthead" role="row">
                <span role="columnheader">What to do</span>
                <span role="columnheader">Exposure cut</span>
                <span role="columnheader">Owner</span>
                <span role="columnheader">Target date</span>
                <span role="columnheader">Status</span>
              </div>
              {decisions.map((d) => (
                <DecisionRow key={d.risk.id} d={d} currency={spend.currency} onEnter={() => prefetchRiskDetail(qc, ws, d.risk.id)} />
              ))}
            </div>
          )}
        </Card>

        <Card id="x-kind" title="Score by kind of risk" aside={<span className="xc-note">Current scores with sample comparisons</span>}>
          {!ready ? (
            <div className="sk" style={{ height: 52 }} />
          ) : kinds.length === 0 ? (
            <p className="xnone">No open risks of any kind.</p>
          ) : (
            <div className="xkinds">
              {kinds.map((k) => (
                <div key={k.c} className="xkind">
                  <Ring score={k.score} size={40} />
                  <span>
                    <span className="xk-name">{CATEGORIES[k.c as RiskCategory].name}</span>
                    <span className="xk-from"><Delta d={k.score - k.before} /> from <span className="tnum">{k.before}</span></span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card id="x-choke" title="Spend through each chokepoint" aside={<Link to="/" className="xbtn">Open the map</Link>}>
          {!lanes ? (
            <div className="sk" style={{ height: 140 }} />
          ) : chokes.length === 0 ? (
            <p className="xnone">None of your routes passes a chokepoint.</p>
          ) : (
            <ul className="xchokes">
              {chokes.slice(0, 6).map((c) => {
                const l = c.score == null ? null : levelOf(c.score);
                return (
                  <li key={c.id} className="xchoke" data-lvl={l ?? 'none'}>
                    <span className="xq-name">
                      <i className="xq-dot" data-lvl={l ?? undefined} aria-hidden="true" />
                      {c.name}
                    </span>
                    <span className="xq-bar" aria-hidden="true">
                      <i style={{ width: `${Math.max(4, (c.spend / (chokes[0].spend || 1)) * 100)}%` }} />
                    </span>
                    <span className="xq-spend tnum">{money(c.spend, spend.currency)}/yr</span>
                    <span className="xq-meta">
                      {plural(c.routes, 'route')}
                      {c.score != null && <> · <span className={`tnum tx-${l}`}>{scoreText(c.score)}</span> {levelWord(c.score).toLowerCase()}</>}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        {/* Business Impact Indicators (User Story 3.4) */}
        <Card id="x-impact" title="Business impact indicators" aside={<span className="xc-note">Live exposure breakdown</span>}>
          {!ready ? (
            <div className="sk" style={{ height: 96 }} />
          ) : (
            <div className="ximpacts">
              <div className="ximp">
                <span className="ximp-label">Financial exposure</span>
                <span className={`ximp-val${totalShare >= 0.4 ? ' tx-high' : ''}`}>{money(atRisk, spend.currency)}</span>
                <span className="ximp-sub">{Math.round(totalShare * 100)}% of {money(spend.total, spend.currency)}/yr spend</span>
                <span className="ximp-bar" aria-hidden="true">
                  <i className={`l-${levelOf(Math.round(totalShare * 100))}`} style={{ width: `${Math.min(100, Math.round(totalShare * 100))}%` }} />
                </span>
              </div>
              <div className="ximp">
                <span className="ximp-label">Operational disruption</span>
                <span className={`ximp-val tx-${levelOf(opDisruptionPct)}`}>{opDisruptionPct}<small>%</small></span>
                <span className="ximp-sub">{plural(exposed, 'supplier')} affected across active routes</span>
                <span className="ximp-bar" aria-hidden="true">
                  <i className={`l-${levelOf(opDisruptionPct)}`} style={{ width: `${opDisruptionPct}%` }} />
                </span>
              </div>
              <div className="ximp">
                <span className="ximp-label">Reputational risk index</span>
                <span className={`ximp-val tx-${levelOf(reputationalIndex)}`}>{reputationalIndex}<small>/100</small></span>
                <span className="ximp-sub">{levelWord(reputationalIndex)} governance &amp; sanctions exposure</span>
                <span className="ximp-bar" aria-hidden="true">
                  <i className={`l-${levelOf(reputationalIndex)}`} style={{ width: `${reputationalIndex}%` }} />
                </span>
              </div>
            </div>
          )}
        </Card>

        {/* Interactive 5x5 Risk Heatmap (User Story 3.3) */}
        <Card
          id="x-heat"
          title="Risk heatmap"
          aside={
            selectedCell ? (
              <button type="button" className="xbtn xexport" onClick={() => setSelectedCell(null)}>
                Clear filter
              </button>
            ) : (
              <span className="xc-note">Likelihood × Impact (click a cell to inspect)</span>
            )
          }
        >
          {!ready ? (
            <div className="sk" style={{ height: 220 }} />
          ) : (
            <div className="xheat-wrap">
              <div className="xheat-matrix">
                <div className="xheat-y" aria-hidden="true">
                  {[5, 4, 3, 2, 1].map((l) => (
                    <span key={l}>{LIKELIHOOD_LABELS[l - 1]}</span>
                  ))}
                </div>
                <div className="xheat-grid" role="grid" aria-label="5 by 5 risk heatmap">
                  {[5, 4, 3, 2, 1].map((l) =>
                    [1, 2, 3, 4, 5].map((i) => {
                      const items = heatmapBuckets.get(`${l}-${i}`) ?? [];
                      const cellLvl = levelOf(l * i * 4);
                      const isSelected = selectedCell?.l === l && selectedCell?.i === i;
                      return (
                        <button
                          key={`${l}-${i}`}
                          type="button"
                          className={`xh-cell l-${cellLvl}${items.length === 0 ? ' empty' : ''}${isSelected ? ' on' : ''}`}
                          aria-pressed={isSelected}
                          aria-label={`Likelihood ${LIKELIHOOD_LABELS[l - 1]}, Impact ${IMPACT_LABELS[i - 1]}: ${plural(items.length, 'risk')}`}
                          onClick={() =>
                            setSelectedCell((cur) => (cur?.l === l && cur?.i === i ? null : { l, i }))
                          }
                        >
                          {items.length > 0 ? items.length : '·'}
                        </button>
                      );
                    }),
                  )}
                </div>
                <div className="xheat-x" aria-hidden="true">
                  {IMPACT_LABELS.map((lbl) => (
                    <span key={lbl}>{lbl}</span>
                  ))}
                </div>
              </div>
              <div className="xheat-axes" aria-hidden="true">
                <span>↑ Likelihood (Rare to Almost certain)</span>
                <span>Impact (Negligible to Severe) →</span>
              </div>

              {selectedCell && (
                <div className="xheat-panel" role="region" aria-label="Selected heatmap quadrant">
                  <div className="xheat-panel-head">
                    <strong>
                      {LIKELIHOOD_LABELS[selectedCell.l - 1]} likelihood × {IMPACT_LABELS[selectedCell.i - 1]} impact ({plural(selectedCellRisks.length, 'risk')})
                    </strong>
                    <button type="button" className="xbtn xexport" onClick={() => setSelectedCell(null)}>
                      Show all
                    </button>
                  </div>
                  {selectedCellRisks.length === 0 ? (
                    <p className="xnone">No active risks currently fall in this quadrant.</p>
                  ) : (
                    <ul className="xheat-list">
                      {selectedCellRisks.map((r) => (
                        <li key={r.id}>
                          <Link
                            to={`/risks/${r.id}`}
                            className="xheat-item"
                            onPointerEnter={() => prefetchRiskDetail(qc, ws, r.id)}
                          >
                            <span>{riskStatement(r, countryName)}</span>
                            <ScorePill score={r.score} small />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
        </Card>

        {/* Predictive Risk Forecast 3M / 6M / 12M (User Story 3.5) */}
        <Card
          id="x-forecast"
          title="Predictive risk forecast"
          aside={
            <div className="xseg" role="group" aria-label="Forecast horizon">
              {([3, 6, 12] as ForecastHorizon[]).map((h) => (
                <button
                  key={h}
                  type="button"
                  aria-pressed={forecastHorizon === h}
                  className={forecastHorizon === h ? 'on' : undefined}
                  onClick={() => setForecastHorizon(h)}
                >
                  {h}M
                </button>
              ))}
            </div>
          }
        >
          <p className="xc-lede">Illustrative projection from today’s score. Shaded areas show the model’s 80% and 95% ranges.</p>
          {!ready ? (
            <div className="sk" style={{ height: 200 }} />
          ) : (
            <ForecastChart points={forecastPoints} horizon={forecastHorizon} />
          )}
        </Card>

        <p className="xfoot">
          Scores, risks, feeds, routes and the spend with each supplier are live. Each risk’s sentence and step are worded from its kind and place; open a risk to see the reports behind it. The trend, each kind’s score a month ago, owners, target dates, status{spend.live ? '' : ' and the total spend'} are sample data for the demo.
        </p>
      </main>

      {/* right: the live feed and the data feeds */}
      <aside className="xside" aria-label="Risks to your business">
        <Card id="x-feed" title="Risks to your business" aside={<Link to="/register" className="xbtn">All {fmtInt(storyCount)} risks</Link>} className="xfeed">
          {risks.isPending ? (
            <div className="sk" style={{ height: 300 }} />
          ) : feed.length === 0 ? (
            <p className="xnone">No open risks. New ones appear here as the feeds find them.</p>
          ) : (
            <div className="xf-list rp-rows" ref={feedMotion.ref}>
              {feed.map((r) => (
                <div key={r.id} {...feedMotion.row(r.id)}>
                  <RiskFeedRow r={r} now={now} spendBy={spendBy} />
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card id="x-feeds" title="Data feeds" aside={sources.length ? <span className="xc-note tnum">{fmtInt(live.length)} of {fmtInt(sources.length)} up</span> : undefined}>
          {health.isPending ? (
            <div className="sk" style={{ height: 160 }} />
          ) : !sources.length ? (
            <p className="xnone">No feed has run yet.</p>
          ) : (
            <>
              <div className="xbars" aria-hidden="true">
                {sources.map((s) => <i key={s.source} className={isLive(s) ? 'ok' : 'down'} />)}
              </div>
              <ul className="xsrc">
                {sources.map((s) => (
                  <li key={s.source} className={isLive(s) ? 'ok' : 'down'}>
                    <i aria-hidden="true" />
                    <span>{feedName(s.source)}</span>
                    <span className="tnum">{isLive(s) ? shortAgo(s.last_success_at, now) : s.status === 'throttled' ? 'Paused' : 'Down'}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </aside>
    </div>
  );
}
