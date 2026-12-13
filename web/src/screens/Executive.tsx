// The Executive screen: the same workspace as the Risk manager, read as one page of cards.
// It speaks of risks to the business, not of news: each risk is a sentence on what could go
// wrong, what it reaches, what that is worth a year and the one thing to do (exec/model.ts).
// Left: where things stand (overall risk and its trend, four figures) and a way to ask, which
// stays in view. Middle: the biggest risk, the decisions the top risks call for, the score of
// each kind of risk, and the chokepoints the routes pass with the spend through each. Right:
// the risks to the business, newest first, and the data feeds behind them. The Risk manager
// keeps the map and the reports; this page has neither.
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
import { CATEGORIES, CATEGORY_ORDER, LEVELS, feedName, fmtDate, fmtInt, levelOf, plural, scoreText, type Level, type RiskCategory } from '../lib/format';
import { isLive } from '../lib/feeds';
import { motionOff } from '../lib/motion';
import { rowPlace, rowReason } from '../ui/rows';
import { countryName } from '../map/geo';
import { Icon } from '../ui/Icon';
import { useChokepoints } from '../map/Chokepoints';
import { useLanes } from '../map/lanes';
import { useGazetteer } from '../map/data';
import { ErrorState } from '../ui/parts';
import { CountUp } from '../live/CountUp';
import { useNow } from '../live/LiveDot';
import { useListMotion } from '../live/presence';
import * as demo from './exec/demo';
import {
  chokeRows, chooseStep, kindScores, levelWord, money, postureLine, postureOf, reachWords, riskStatement, shortAgo, spendAtRisk, spendOf,
  storySpend, suppliersExposed, yearlySpend,
} from './exec/model';
import './exec/exec.css';

type Alert = S['Alert'];
const FEED_ROWS = 8;

// --- kept from the first Executive brief (tests/unit/lib.test.ts) ---------------------------

/** One sentence on how many risks touch the business and the most serious one. */
export function headline(stories: number, top: Pick<Risk, 'score'> | undefined, place: string | undefined): { lead: string; detail: string | null } {
  if (!stories || !top) return { lead: 'Nothing touches your business right now.', detail: null };
  const lead = `${fmtInt(stories)} ${stories === 1 ? 'risk touches' : 'risks touch'} your business.`;
  const lvl = levelOf(top.score);
  if (lvl === 'low') return { lead, detail: `All are low. The highest scores ${scoreText(top.score)} of 100.` };
  return { lead, detail: `The most serious is ${place ?? 'one risk'}, ${LEVELS[lvl].name.toLowerCase()} at ${scoreText(top.score)}.` };
}

/** Per kind of risk: how many stories, and the level of the highest one. Highest first. */
export function byKind(counts: Partial<Record<string, number>> | undefined, stories: readonly Pick<Risk, 'category' | 'score'>[]) {
  const max = new Map<string, number>();
  for (const r of stories) max.set(r.category, Math.max(max.get(r.category) ?? 0, r.score));
  return CATEGORY_ORDER.filter((c) => (counts?.[c] ?? 0) > 0)
    .map((c) => ({ c, n: counts?.[c] ?? 0, top: max.get(c) ?? null }))
    .sort((a, b) => (b.top ?? -1) - (a.top ?? -1) || b.n - a.n);
}

// --- small parts ----------------------------------------------------------------------------

/** A score in a ring: the arc is the score out of 100, in its level's colour. */
function Ring({ score, size = 36 }: { score: number; size?: number }) {
  const lvl = levelOf(score);
  const r = size / 2 - 2.5;
  const c = 2 * Math.PI * r;
  return (
    <span className="xring" style={{ width: size, height: size }} data-lvl={lvl}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} className="xr-track" />
        <circle
          cx={size / 2} cy={size / 2} r={r} className="xr-arc"
          strokeDasharray={`${(c * Math.min(100, score)) / 100} ${c}`}
          style={{ ['--c' as string]: `${c}` }}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="xr-n tnum">{scoreText(score)}</span>
    </span>
  );
}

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

type SpendBy = ReadonlyMap<string, { spend: number | null; currency: string | null }>;

/** "Reaches 7 suppliers and 8 routes, $7.3M a year": what a risk touches and what that is worth. */
function exposureLine(r: Risk, spendBy: SpendBy): string {
  const s = storySpend(r, spendBy);
  return `Reaches ${reachWords(r)}${s ? `, ${money(s.total, s.currency)} a year` : ''}`;
}

function FeedItem({ r, now, spendBy }: { r: Risk; now: number; spendBy: SpendBy }) {
  const qc = useQueryClient();
  const { workspace } = useSession();
  const said = riskStatement(r, countryName);
  return (
    <Link to={`/risks/${r.id}`} className="xfeed-i" onPointerEnter={() => prefetchRiskDetail(qc, workspace.id, r.id)}>
      <Ring score={r.score} />
      <span className="xf-t">
        <span className="xf-h" title={said}>{said}</span>
        <span className="xf-s">{exposureLine(r, spendBy)}</span>
      </span>
      <span className="xf-w tnum">{shortAgo(r.last_seen_at, now)}</span>
    </Link>
  );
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
  const spendBy: SpendBy = useMemo(
    () => new Map((list.data?.items ?? []).map((e) => [e.id, { spend: spendOf(e.exposure.annual_spend), currency: e.exposure.spend_currency ?? null }])),
    [list.data],
  );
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
      {/* left: where things stand */}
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
        {!ready ? (
          <div className="sk" style={{ height: 96, width: '90%' }} />
        ) : (
          <header className="xhead">
            <h1 className="xh">{postureLine(posture, range)}</h1>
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
            sub={`${Math.round(totalShare * 100)}% of ${money(spend.total, spend.currency)}/yr`}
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
          <p className="xa-lead">
            {open ? `${plural(open, 'decision')} ${open === 1 ? 'is' : 'are'} open.` : 'No decision is open.'}
            {ownerless > 0 && <span> {ownerless === 1 ? 'One has' : `${ownerless} have`} no owner.</span>}
          </p>
          <Ask suggestions={suggestions} />
        </div>
      </aside>

      {/* middle: by kind, decisions, chokepoints */}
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
          <p className="xc-lede">One step for each of your highest risks, and the risk it answers. Exposure cut is the yearly spend the step takes out of the risk.</p>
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

        <Card id="x-kind" title="Score by kind of risk" aside={<span className="xc-note">Now, and the change from 30 days ago</span>}>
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
                  <FeedItem r={r} now={now} spendBy={spendBy} />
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
