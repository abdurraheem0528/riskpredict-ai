// The Executive brief (DESIGN.md): three tabs. Heatmap: where risk is concentrated, by how
// likely and how harmful each open risk is (live). Forecast: the score over a chosen range
// with its likely range, month by month (past and forecast are sample until the API keeps
// them). Recommendations: every suggestion with Accept and Decline, and the history.
import { useMemo, useState } from 'react';
import { CATEGORIES, CATEGORY_ORDER, IMPACT as IMP, LIKELIHOOD as LIK, fmtInt, levelOf, outOf5, scoreText, type Level, type RiskCategory } from '../../lib/format';
import { Link, navigate, useLocation } from '../../lib/router';
import { rowPlace } from '../../ui/rows';
import { ErrorState } from '../../ui/parts';
import { exportFile } from '../../app/exportFile';
import { isReadOnlyRole, useSession } from '../../app/Session';
import { money, reachWords } from './model';
import { DAY, DECISION_SAMPLE_NOTE, HELD_UP, forecast, shortDate, summary } from './overview';
import { Chev, SEV, SevGlyph } from './parts';
import { Chart, ChartKey } from './Chart';
import { DecisionActions, agoWords } from './Decide';
import { useExec } from './useExec';

type Tab = 'heatmap' | 'forecast' | 'recommendations';
const TABS: [Tab, string][] = [['heatmap', 'Heatmap'], ['forecast', 'Forecast'], ['recommendations', 'Recommendations']];
const IMP_SHORT = ['Neg.', 'Minor', 'Mod.', 'Major', 'Sev.'] as const;
const RGB: Record<Level, string> = { crit: '255,66,69', high: '255,146,48', med: '255,214,0', low: '142,142,147' };
/** The zone of a cell: likelihood times impact, each 1 to 5. */
export const zoneOf = (l: number, i: number): Level => (l * i >= 16 ? 'crit' : l * i >= 10 ? 'high' : l * i >= 5 ? 'med' : 'low');

function Heatmap({ x }: { x: ReturnType<typeof useExec> }) {
  const [category, setCategory] = useState<RiskCategory | ''>('');
  const rows = useMemo(() => x.stories.filter((r) => !category || r.category === category), [x.stories, category]);
  const cells = useMemo(() => {
    const m = new Map<string, typeof rows>();
    for (const r of rows) {
      const k = `${outOf5(r.likelihood)}-${outOf5(r.impact)}`;
      m.set(k, [...(m.get(k) ?? []), r]);
    }
    return m;
  }, [rows]);
  // start on the most serious cell that has risks
  const first = useMemo(() => {
    let best: [number, number] | null = null;
    for (const [k, v] of cells) {
      if (!v.length) continue;
      const [l, i] = k.split('-').map(Number);
      if (!best || l * i > best[0] * best[1]) best = [l, i];
    }
    return best;
  }, [cells]);
  const [sel, setSel] = useState<[number, number] | null>(null);
  const cur = sel ?? first;
  const inCell = cur ? cells.get(`${cur[0]}-${cur[1]}`) ?? [] : [];
  const busiest = [...cells.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  const cats = CATEGORY_ORDER.filter((c) => x.stories.some((r) => r.category === c));
  return <div className="cols c-heat">
    <section className="grp pad" aria-labelledby="h-heat">
      <div className="ph"><div><h2 id="h-heat">Where risk is concentrated</h2>
        <p className="hcap">{fmtInt(rows.length)} open {rows.length === 1 ? 'risk' : 'risks'} by how likely they are and how much they would hurt. Select a cell to see its risks.</p></div>
        <label className="ctl"><span className="vh">Kind of risk</span>
          <select className="pop" value={category} onChange={(e) => { setCategory(e.target.value as RiskCategory | ''); setSel(null); }}>
            <option value="">All kinds of risk</option>{cats.map((c) => <option key={c} value={c}>{CATEGORIES[c].name}</option>)}
          </select></label>
      </div>
      <div className="filt"><span className="zk">{(['crit', 'high', 'med', 'low'] as Level[]).map((z) => <span key={z}><SevGlyph level={z} size={16} />{SEV[z].word}</span>)}</span></div>
      <div className="heat">
        <div className="ylab">Likelihood</div>
        <div className="hg" role="grid" aria-label="Risks by likelihood and impact">
          {[5, 4, 3, 2, 1].map((l) => <div key={l} role="row" className="hrow-g">
            <div className="hy" role="rowheader">{LIK[l - 1]}</div>
            {[1, 2, 3, 4, 5].map((i) => {
              const n = cells.get(`${l}-${i}`)?.length ?? 0;
              const z = zoneOf(l, i);
              const on = cur?.[0] === l && cur?.[1] === i;
              return <div key={i} role="gridcell">
                <button type="button" className={'hc' + (on ? ' sel' : '')} aria-pressed={on} disabled={!n}
                  aria-label={`${LIK[l - 1]}, ${IMP[i - 1]}: ${n} ${n === 1 ? 'risk' : 'risks'}, ${SEV[z].word} zone`}
                  style={{ background: n ? `rgba(${RGB[z]},${(0.3 + 0.16 * Math.min(n, 4)).toFixed(2)})` : 'rgba(235,235,245,.05)' }}
                  onClick={() => setSel([l, i])}>{n ? <b className="num">{n}</b> : null}</button>
              </div>;
            })}
          </div>)}
          <div className="hrow-g" role="row"><div role="presentation" />{IMP.map((t, k) => <div key={t} className="hx-l" role="columnheader"><span className="full">{t}</span><span className="short" aria-hidden="true">{IMP_SHORT[k]}</span></div>)}</div>
        </div>
        <div className="xlab">Impact</div>
      </div>
    </section>
    <div className="stack">
      <section aria-labelledby="h-cell"><h2 className="lh" id="h-cell">{cur ? `${LIK[cur[0] - 1]}, ${IMP[cur[1] - 1].toLowerCase()}` : 'No risks'}</h2>
        <ul className="grp list">
          {inCell.map((r) => <li key={r.id}><Link className="row" to={'/risks/' + r.id}><SevGlyph level={levelOf(r.score)} />
            <span className="rt"><b>{rowPlace(r)}</b><small>{reachWords(r)}</small></span>
            <span className="rs"><b className="num">{scoreText(r.score)}</b><small>{SEV[levelOf(r.score)].word}</small></span><Chev /></Link></li>)}
          {!inCell.length && <li className="pad"><p className="hcap">No open risks in this cell.</p></li>}
        </ul></section>
      <section aria-labelledby="h-read"><h2 className="lh" id="h-read">How to read it</h2>
        <div className="grp pad prose"><p>Colour shows the zone: likelihood times impact. The number is how many open risks sit in that cell.</p>
          {busiest && <p>Most risks sit in {LIK[Number(busiest[0].split('-')[0]) - 1].toLowerCase()} likelihood, {IMP[Number(busiest[0].split('-')[1]) - 1].toLowerCase()} impact ({fmtInt(busiest[1].length)} of {fmtInt(rows.length)}).</p>}</div></section>
    </div>
  </div>;
}

const PAST: [number, string][] = [[30, '1 mo'], [90, '3 mo']];
const NEED = (v: number) => `Needs ${v} days of history`;
const AHEAD: [number, string][] = [[90, '3 mo'], [180, '6 mo'], [365, '12 mo']];

function Seg({ label, options, value, onChange, max, reason }: {
  label: string; options: [number, string][]; value: number; onChange: (v: number) => void; max?: number; reason?: (v: number) => string;
}) {
  const id = 'seg-' + label.toLowerCase();
  const words = (s: string) => s.replace('mo', s.startsWith('1 ') ? 'month' : 'months');
  return <div className="segw"><span className="segl" id={id}>{label}</span>
    <div className="seg" role="radiogroup" aria-labelledby={id} onKeyDown={(e) => {
      const i = options.findIndex(([v]) => v === value);
      const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      let k = i;
      for (let t = 0; t < options.length; t++) {
        k = (k + step + options.length) % options.length;
        if (max === undefined || options[k][0] <= max) break;
      }
      if (max !== undefined && options[k][0] > max) return;
      onChange(options[k][0]);
      (e.currentTarget.children[k] as HTMLElement | undefined)?.focus();
    }}>
      {options.map(([v, t]) => {
        const off = max !== undefined && v > max;
        const first = !options.some(([o]) => o === value) && v === options[0][0];
        return <button key={v} type="button" role="radio" aria-checked={v === value} aria-disabled={off || undefined} title={off ? reason?.(v) : undefined}
          tabIndex={v === value || (first && !off) ? 0 : -1} className={off ? 'off' : undefined}
          aria-label={off ? `${words(t)}, ${reason?.(v) ?? 'not available'}` : words(t)} onClick={() => { if (!off) onChange(v); }}>{t}</button>;
      })}
    </div></div>;
}

function Forecast({ x }: { x: ReturnType<typeof useExec> }) {
  const [back, setBack] = useState(90);
  const [ahead, setAhead] = useState(90);
  // the past can only reach back as far as this workspace has scores
  const have = Math.max(0, x.past.length - 1);
  const shownBack = Math.min(back, have);
  const exact = PAST.some(([v]) => v === shownBack);
  const past = useMemo(() => x.past.slice(x.past.length - 1 - shownBack), [x.past, shownBack]);
  const pastText = shownBack === 0 ? 'today only, as there are no past scores yet'
    : exact ? `the past ${shownBack === 30 ? 'month' : '3 months'}` : `the past ${shownBack === 1 ? 'day' : `${shownBack} days`}, all the history there is`;
  const future = useMemo(() => forecast(x.score, ahead), [x.score, ahead]);
  const months = Array.from({ length: Math.round(ahead / 30) + 1 }, (_, m) => Math.min(future.length - 1, Math.round(m * 30.4)));
  const end = future[future.length - 1];
  return <div className="cols c-fc">
    <section className="grp score" aria-labelledby="h-fc">
      <div className="sh"><h2 id="h-fc">Risk score and forecast</h2>
        <div className="ctls"><Seg label="Past" options={PAST} value={exact ? shownBack : -1} onChange={setBack} max={have} reason={NEED} /><Seg label="Forecast" options={AHEAD} value={ahead} onChange={setAhead} /></div></div>
      <p className="sum">{summary(x.score, x.past, end, x.stories[0], x.now, ahead)}</p>
      <p className="vh" role="status">Showing {pastText} and a {Math.round(ahead / 30)}-month forecast.</p>
      <Chart past={past} future={future} score={x.score} now={x.now} />
      <ChartKey />
    </section>
    <section aria-labelledby="h-fct"><h2 className="lh" id="h-fct">Month by month</h2>
      <div className="grp"><table className="tbl">
        <thead><tr><th scope="col">Month</th><th scope="col">Forecast</th><th scope="col">Likely, 80%</th><th scope="col">95%</th></tr></thead>
        <tbody>{months.map((d) => {
          const b = future[d];
          return <tr key={d}><th scope="row">{d === 0 ? 'Today' : shortDate(new Date(x.now.getTime() + d * DAY))}</th>
            <td><b className="num">{scoreText(b.mid)}</b> <small className="hcap">{SEV[levelOf(b.mid)].word}</small></td>
            <td className="num">{d === 0 ? '–' : `${scoreText(b.lo80)} to ${scoreText(b.hi80)}`}</td>
            <td className="num">{d === 0 ? '–' : `${scoreText(b.lo95)} to ${scoreText(b.hi95)}`}</td></tr>;
        })}</tbody>
      </table></div>
      <p className="foot">Past scores and the forecast are estimates for now.</p>
    </section>
  </div>;
}

function Recommendations({ x }: { x: ReturnType<typeof useExec> }) {
  const history = Object.entries(x.decided)
    .map(([id, d]) => ({ id, d, rec: x.decisions.find((r) => r.risk.id === id) }))
    .filter((h) => h.rec).sort((a, b) => b.d.at - a.d.at);
  return <div className="cols c-recs">
    <section aria-labelledby="h-recs"><div className="ph"><div><h2 id="h-recs">What the AI suggests</h2>
      <p className="hcap">One step for each of your {x.decisions.length} highest risks, highest first. You can undo a decision for 24 hours.</p>
      {x.decisions.length > 0 && <p className="hcap decision-note">{DECISION_SAMPLE_NOTE}</p>}</div></div>
      <ol className="grp list recs">
        {x.decisions.map((d) => <li key={d.risk.id} className="rec"><span className="rn num">{d.rank}</span>
          <div className="rb"><h3>{d.step}</h3>
            <p>{d.why} <Link className="ilink" to={'/risks/' + d.risk.id}>{rowPlace(d.risk)}</Link></p>
            <div className="ra"><dl className="dm">
              <div><dt>Cuts exposure, a year</dt><dd>{d.cut > 0 && x.atRisk > 0 ? money(d.cut, x.spend.currency) : 'Not estimated yet'}</dd></div>
              <div><dt>Decide by</dt><dd>{shortDate(d.due)}</dd></div>
              <div><dt>Owner</dt><dd>{d.owner ?? 'Not assigned'}</dd></div>
              <div><dt>Held up in similar cases</dt><dd>{HELD_UP.share}%</dd></div>
            </dl></div>
            <DecisionActions id={d.risk.id} wide={false} state={x.decided[d.risk.id]} onDecide={(v) => x.decide(d.risk.id, v)} />
          </div></li>)}
        {!x.decisions.length && <li className="pad"><p className="hcap">No suggestions: there are no open risks.</p></li>}
      </ol></section>
    <section aria-labelledby="h-hist"><h2 className="lh" id="h-hist">History</h2>
      <ul className="grp list">
        {history.map((h) => <li key={h.id} className="hrow"><span className="rt"><b>{h.rec!.step}</b>
          <small>{h.d.status === 'accepted' ? 'Accepted' : 'Declined'} by you {agoWords(new Date(h.d.at).toISOString())}{h.d.reason ? `. Reason: ${h.d.reason}` : ''}</small></span></li>)}
        {!history.length && <li className="pad"><p className="hcap">Decisions you make appear here.</p></li>}
      </ul>
    </section>
  </div>;
}

export function Brief() {
  const x = useExec();
  const { query } = useLocation();
  const { workspace, role, portalRole } = useSession();
  const tab = (TABS.find(([t]) => t === query.get('tab'))?.[0] ?? 'heatmap') as Tab;
  const [saving, setSaving] = useState<'idle' | 'busy' | 'failed'>('idle');
  if (x.summary.isError || x.risks.isError)
    return <div className="hxp page"><ErrorState error={x.summary.error ?? x.risks.error} retry={() => { void x.summary.refetch(); void x.risks.refetch(); }} /></div>;
  return <div className="hxp page">
    <div className="phead"><h1>Executive brief</h1><p>{x.summary.data?.last_scored_at ? `Updated ${agoWords(x.summary.data.last_scored_at)}.` : ''}{isReadOnlyRole(role, portalRole) ? ' View only.' : ''}</p>
      {saving === 'failed' && <p role="alert">The brief could not be made.</p>}
      <button type="button" className="btn" disabled={saving === 'busy'} aria-busy={saving === 'busy'} title="The executive brief as a PDF. Export has Word, PowerPoint and Excel." onClick={async () => {
        setSaving('busy');
        try { await exportFile(workspace.id, 'executive_brief', 'pdf'); setSaving('idle'); } catch { setSaving('failed'); }
      }}>{saving === 'busy' ? 'Preparing…' : saving === 'failed' ? 'Try again' : 'Download PDF'}</button></div>
    <nav className="tabs" aria-label="Brief sections">
      {TABS.map(([t, label]) => <a key={t} href={`/executive?panel=brief&tab=${t}`} aria-current={t === tab ? 'page' : undefined}
        onClick={(e) => { e.preventDefault(); navigate(`/executive?panel=brief&tab=${t}`, { replace: true }); }}>{label}</a>)}
    </nav>
    {x.risks.isPending ? <div className="grp pad hsk" aria-busy="true"><span role="status" className="vh">Loading the brief</span><i style={{ width: '40%' }} /><i /><i style={{ height: 320 }} /></div>
      : tab === 'heatmap' ? <Heatmap x={x} /> : tab === 'forecast' ? <Forecast x={x} /> : <Recommendations x={x} />}
  </div>;
}
