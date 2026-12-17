// The executive Overview (DESIGN.md): one screen that answers "where do we stand, and what do
// I need to decide?" Left: the risk score, the sentence that explains it, what it is made of,
// the limit chart and the key figures. Right: the decision waiting and the highest risks.
//
// Live from the API: today's score, every risk, place, supplier, spend, feed and the compliance
// index. Sample, from ./demo and ./overview (the API has none yet): the past scores (only the
// days the workspace has existed), the forecast, model accuracy, and decision owners and dates. Decisions are kept in
// this browser until the API stores an executive's decisions. The footnote says so.
import { useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useFeedHealth } from '../../api/queries';
import { fetchComplianceSummary } from '../../api/portal';
import { feedName, fmtInt, levelOf, scoreText, type Level } from '../../lib/format';
import { isLive } from '../../lib/feeds';
import { Link } from '../../lib/router';
import { rowPlace } from '../../ui/rows';
import { ErrorState } from '../../ui/parts';
import { money, reachWords } from './model';
import { ACCURACY, HELD_UP, change30, drivers, forecast, levelCountText, levelCounts, shortDate, summary } from './overview';
import { Chev, Define, Down, Late, Note, SEV, SevGlyph, Up } from './parts';
import { Chart, ChartKey, spanWords } from './Chart';
import { DecisionActions, agoWords } from './Decide';
import { useExec, type Decision } from './useExec';
import type { DecisionState } from './overview';

const HORIZON = 90;

function Metric({ label, to, value, unit, tag, delta, wide, na }: {
  label: string; to: string; value: string; unit: string; tag?: { level: Level; word: string }; delta?: ReactNode; wide?: boolean; na?: boolean;
}) {
  return <Link className={wide ? 'met mheat' : 'met'} to={to}>
    <span className="ml">{label}<Chev /></span>
    <span className="mvrow"><span className={na ? 'mv na' : 'mv num r'}>{value}</span>{unit && <span className="mu">{unit}</span>}
      {tag && <span className="mtag" style={{ color: tag.level === 'low' ? undefined : SEV[tag.level].color }}><SevGlyph level={tag.level} size={14} />{tag.word}</span>}</span>
    {delta}
  </Link>;
}

function DecisionCard({ d, x, next, waiting, onNext, onDecide }: {
  d: Decision; x: ReturnType<typeof useExec>; next: Decision | undefined; waiting: number; onNext: () => void; onDecide: (v: DecisionState | null) => void;
}) {
  const state = x.decided[d.risk.id];
  return <ul className="grp list">
    <li className="dec">
      <h3>{d.step}</h3>
      <p className="dk">Suggested by RiskPredict AI for <Link to={'/risks/' + d.risk.id}>{rowPlace(d.risk)}</Link>.</p>
      <Define label={`Held up in ${HELD_UP.share}% of similar cases`}>
        Of {HELD_UP.of} past recommendations like this one, {HELD_UP.worked} cut the loss they targeted. Sample figure until the model reports its record.
      </Define>
      <p className="dt">{d.why}</p>
      <dl className="dm">
        <div><dt>Cuts exposure, a year</dt><dd>{d.cut > 0 && x.atRisk > 0 ? `${money(d.cut, x.spend.currency)} of ${money(x.atRisk, x.spend.currency)}` : 'Not estimated yet'}</dd></div>
        <div><dt>Decide by</dt><dd>{shortDate(d.due)}</dd></div>
        <div><dt>Owner</dt><dd>{d.owner ?? 'Not assigned'}</dd></div>
      </dl>
      <DecisionActions id={d.risk.id} state={state} due={shortDate(d.due)} onDecide={onDecide} />
    </li>
    {state && next && <li><button type="button" className="row hmore" onClick={onNext}>
      <span className="rt"><b>Next: {next.step}</b><small>{waiting === 1 ? '1 decision waiting' : `${waiting} decisions waiting`}</small></span><Chev />
    </button></li>}
    {!state && waiting > 1 && <li><Link className="row hmore" to="/executive?panel=brief&tab=recommendations">
      <span className="rt"><b>{waiting - 1 === 1 ? '1 more decision' : `${waiting - 1} more decisions`}</b></span><Chev /></Link></li>}
  </ul>;
}

export function Overview() {
  const x = useExec();
  const { ws, summary: summaryQ, risks, stories, score, past, now } = x;
  const health = useFeedHealth();
  const compliance = useQuery({ queryKey: [ws, 'compliance', 'summary'], queryFn: () => fetchComplianceSummary(ws), retry: false });
  const future = useMemo(() => forecast(score, HORIZON), [score]);
  const [shown, setShown] = useState<string | null>(null);

  if (summaryQ.isError || risks.isError)
    return <div className="hxp ov"><div className="content"><ErrorState error={summaryQ.error ?? risks.error} retry={() => { void summaryQ.refetch(); void risks.refetch(); }} /></div></div>;
  if (risks.isPending)
    return <div className="hxp ov"><div className="content" aria-busy="true">
      <div className="phead"><h1>Overview</h1><p role="status">Loading the risk score…</p></div>
      <div className="lcol"><div className="grp pad hsk"><i style={{ width: '30%' }} /><i style={{ width: '18%', height: 56 }} /><i /><i style={{ width: '70%' }} /><i style={{ height: 180 }} /></div></div>
      <div className="rcol"><div className="grp pad hsk"><i style={{ width: '60%' }} /><i /><i /><i style={{ height: 36 }} /></div></div>
    </div></div>;

  const parts = drivers(stories, score);
  const level = levelOf(score);
  const ch = change30(past);
  const historyText = x.ageDays === 0 ? 'History starts today' : x.ageDays === 1 ? '1 day of history' : `${x.ageDays} days of history`;
  const pastDays = past.length - 1;
  const rangeText = pastDays < 1 ? 'Today and the next 3 months' : `Past ${spanWords(pastDays)} and next 3 months`;
  const noMoney = x.atRiskBasis === 'none' && stories.length > 0;
  const pctOfSpend = x.spend.total ? Math.round((x.atRisk / x.spend.total) * 100) : 0;
  const down = (health.data?.sources ?? []).filter((s) => !isLive(s));
  const lastOk = down.map((s) => s.last_success_at).filter(Boolean).sort()[0];
  const counts = levelCounts(stories);
  const top5 = stories.slice(0, 5);
  const comp = compliance.data;
  const noRules = !!comp && comp.regulations_count === 0;
  const sentence = summary(score, past, future[future.length - 1], stories[0], now, HORIZON);
  const waitingList = x.decisions.filter((d) => !x.decided[d.risk.id]);
  const current = x.decisions.find((d) => d.risk.id === shown) ?? waitingList[0];
  const nextUp = waitingList.find((d) => d.risk.id !== current?.risk.id);
  const pick = (id: string) => {
    setShown(id);
    document.getElementById('decision')?.focus();
  };

  return <div className="hxp ov">
    <a className="skip" href="#decision">Skip to decision</a>
    <div className="content">
      <div className="phead">
        <h1>Overview</h1>
        <p>{summaryQ.data?.last_scored_at ? `Updated ${agoWords(summaryQ.data.last_scored_at)}.` : 'Not scored yet.'} Changes are over the last 30 days.</p>
        {down.length > 0 && <p className="stale"><Late /><span>
          {down.length === 1 ? `${feedName(down[0].source)} is late` : `${down.length} feeds are late`}
          {lastOk ? `, so the score uses its data from ${new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(new Date(lastOk))}.` : '.'}{' '}
          <Link to="/connect">See sources</Link></span></p>}
      </div>

      <div className="lcol">
        <section className="grp score" aria-labelledby="sh">
          <div className="sh"><h2 id="sh">Risk score</h2>
            <div className="ctls hrng"><span>{rangeText}</span><Link className="more2" to="/executive?panel=brief&tab=forecast">Change range<Chev /></Link></div>
          </div>
          <div className="big">
            <span className="num r">{scoreText(score)}</span>
            <span className="bmeta">
              <span className="hlvl" style={{ color: level === 'low' ? undefined : SEV[level].color }}><SevGlyph level={level} size={18} />{SEV[level].word}</span>
              <span className="chg">{x.hasHistory ? <>{ch.d > 0 ? <Up /> : ch.d < 0 ? <Down /> : null}{ch.text}</> : historyText}</span>
              {x.hasHistory && <Define label={`Score accuracy ${ACCURACY}%`}>In past quarters, {ACCURACY}% of scores at this level were within 5 points of what happened. Sample figure until the model reports its record.</Define>}
            </span>
          </div>
          <p className="sum">{sentence}</p>
          {parts.named.length > 0 && <div className="why"><span>Of the {scoreText(score)} points:</span>
            {parts.named.map((p) => <Link key={p.risk.id} to={'/risks/' + p.risk.id}>{rowPlace(p.risk)} <b className="pts">+{p.points}</b></Link>)}
            {parts.restCount > 0 && <span className="oth">{parts.restCount === 1 ? '1 other risk' : `${parts.restCount} other risks`} <b className="pts">+{parts.rest}</b></span>}
          </div>}
          <Chart past={past} future={future} score={score} now={now} />
          <ChartKey />
        </section>

        <h2 className="vh" id="h-fig">Key figures</h2>
        <section className="grp mets" aria-labelledby="h-fig">
          <Metric label="Money at risk" to="/executive?panel=brief" na={noMoney} value={noMoney ? 'Not estimated yet' : money(x.atRisk, x.spend.currency)} unit={noMoney ? '' : 'a year'}
            delta={<span className="md">{noMoney ? (x.spend.live ? 'No risk touches a supplier with spend yet' : 'Add annual spend to your suppliers')
              : !x.spend.live ? 'Estimated, add annual spend to your suppliers'
                : `${pctOfSpend}% of ${money(x.spend.total, x.spend.currency)} spend${x.atRiskBasis === 'suppliers' ? ', estimated from supplier spend' : ''}`}</span>} />
          <Metric label="Operations at risk" to="/executive?panel=brief" value={`${x.ops}%`} unit="of operations"
            delta={<span className="md">{fmtInt(x.exposed)} of {fmtInt(x.suppliers.length)} suppliers exposed</span>} />
          <Metric label="Reputation risk" to="/executive?panel=brief" value={String(x.rep)} unit="of 100" tag={{ level: levelOf(x.rep), word: SEV[levelOf(x.rep)].word }} />
          <Metric label="Compliance" to="/compliance" na={noRules} value={noRules ? 'Not set up' : comp ? `${Math.round(comp.compliance_index)}%` : '–'}
            unit={noRules ? '' : comp ? `${fmtInt(comp.open_gaps)} open gaps` : compliance.isError ? 'Not available' : 'Loading'}
            delta={noRules ? <span className="md">Add the rules you follow</span> : undefined}
            tag={comp && !noRules ? { level: comp.band === 'green' ? 'low' : comp.band === 'amber' ? 'med' : 'crit', word: comp.band === 'green' ? 'On track' : comp.band === 'amber' ? 'Watch' : 'At risk' } : undefined} />
          <Metric wide label="Where risks sit" to="/executive?panel=brief" value={fmtInt(x.storyCount)} unit={x.storyCount === 1 ? 'risk' : 'risks'}
            delta={<span className="md">{levelCountText(counts)}</span>} />
        </section>
        <p className="foot">Today’s score, risks, suppliers, spend and compliance are live. The forecast, decision owners and due dates are estimates for now. Your decisions are saved in this browser.</p>
      </div>

      <div className="rcol">
        <section aria-labelledby="h-att" id="decision" className="decsec" tabIndex={-1}>
          <h2 className="lh" id="h-att">{waitingList.length ? (waitingList.length === 1 ? '1 decision waiting' : `${waitingList.length} decisions waiting`) : 'Decisions'}</h2>
          {current
            ? <DecisionCard d={current} x={x} waiting={waitingList.length} next={nextUp} onNext={() => nextUp && pick(nextUp.risk.id)}
              onDecide={(v) => { setShown(current.risk.id); x.decide(current.risk.id, v); }} />
            : <div className="grp pad"><h3 className="sth">No decisions waiting</h3><p className="hcap">New suggestions appear here when a risk changes.</p>
              <div className="ra2"><Link className="btn lk" to="/executive?panel=brief&tab=recommendations">See past decisions</Link></div></div>}
          {x.saveFailed && <p className="stl err" role="alert"><Note />Your decision could not be kept in this browser. It will be lost when you leave the page.</p>}
        </section>

        <section aria-labelledby="h-top">
          <div className="lhr"><h2 className="lh" id="h-top">Highest risks</h2></div>
          <ul className="grp list">
            {top5.map((r) => {
              const l = levelOf(r.score);
              return <li key={r.id}><Link className="row" to={'/risks/' + r.id}>
                <SevGlyph level={l} />
                <span className="rt"><b>{rowPlace(r)}</b><small>{reachWords(r)}</small></span>
                <span className="rs"><b className="num">{scoreText(r.score)}</b><small>{SEV[l].word}</small></span><Chev />
              </Link></li>;
            })}
            {!top5.length && <li className="pad"><p className="hcap">No open risks.</p></li>}
            <li className="all"><Link className="row hmore" to="/register"><span className="rt"><b>Show all {fmtInt(x.storyCount)} risks</b></span><Chev /></Link></li>
          </ul>
        </section>
      </div>
    </div>
  </div>;
}
