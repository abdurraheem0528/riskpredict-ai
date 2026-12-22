// The risk heat map: likelihood by impact, five by five, in the same words, places and colours as the Executive view.
// It is a grid of buttons a keyboard and a screen reader can use; the one chosen lists its risks below or beside it.
import { useMemo, useState, type CSSProperties } from 'react';
import { IMPACT, LIKELIHOOD, scoreText, type Level } from '../../../lib/format';
import { Link } from '../../../lib/router';
import { zoneOf } from '../../exec/Brief';
import { Chev, SEV, SevGlyph } from '../../exec/parts';
import type { Screen } from '../api';
import { Choose } from './kit';
import './live.css';

type Heat = NonNullable<Screen['heatmap']>;
type Risk = Heat['risks'][number];
export const LEVEL: Record<string, Level> = { critical: 'crit', high: 'high', medium: 'med', low: 'low' };
const RGB: Record<Level, string> = { crit: '255,66,69', high: '255,146,48', med: '255,214,0', low: '142,142,147' };
export const risks = (n: number) => `${n.toLocaleString('en-US')} open ${n === 1 ? 'risk' : 'risks'}`;
export type Narrow = { category: string; country: string };
export const usual = (h: Heat): Narrow => ({ category: h.chosen.categories.join(','), country: h.chosen.country ?? '' });

export function HeatMap({ heat, narrow, onNarrow }: { heat: Heat; narrow: Narrow; onNarrow: (n: Narrow) => void }) {
  const kinds = narrow.category ? narrow.category.split(',') : [];
  const rows = heat.risks.filter((r) => (!kinds.length || kinds.includes(r.category)) && (!narrow.country || r.countries.includes(narrow.country)));
  const several = kinds.length > 1 ? [{ value: narrow.category, label: kinds.map((k) => heat.categories.find((c) => c.key === k)?.name ?? k).join(' and ') }] : [];
  return (
    <div className="lv-heat">
      <div className="lv-bar">
        <p className="lv-count" role="status">{risks(rows.length)}</p>
        <Choose label="Kind of risk" value={narrow.category} onChange={(category) => onNarrow({ ...narrow, category })}
          options={[{ value: '', label: 'All kinds of risk' }, ...several, ...heat.categories.map((c) => ({ value: c.key, label: c.name }))]} />
        {heat.countries.length > 0 && <Choose label="Country" value={narrow.country} onChange={(country) => onNarrow({ ...narrow, country })}
          options={[{ value: '', label: 'All countries' }, ...heat.countries.map((c) => ({ value: c, label: c }))]} />}
      </div>
      <Grid rows={rows} list />
      <p className="lv-key">{(['crit', 'high', 'med', 'low'] as Level[]).map((z) => <span key={z}><SevGlyph level={z} size={14} />{SEV[z].word}</span>)}
        <span>Colour shows likelihood times impact. The number is the open risks in a cell.</span></p>
      {heat.left_out && <p className="lv-key"><span>{heat.left_out}</span></p>}
    </div>
  );
}

/** The grid alone, for a dashboard's tile; with `list` the risks of the chosen cell come with it. */
export function Grid({ rows, list }: { rows: Risk[]; list?: boolean }) {
  const cells = useMemo(() => {
    const m = new Map<string, Risk[]>();
    for (const r of rows) m.set(`${r.likelihood}-${r.impact}`, [...(m.get(`${r.likelihood}-${r.impact}`) ?? []), r]);
    return m;
  }, [rows]);
  const [chosen, setChosen] = useState<string | null>(null);
  // Start on the most serious cell that has risks.
  const worst = [...cells.keys()].sort((a, b) => weight(b) - weight(a))[0];
  const now = chosen && cells.has(chosen) ? chosen : list ? worst : chosen && cells.has(chosen) ? chosen : undefined;
  const inside = now ? cells.get(now)! : [];
  const [l, i] = (now ?? '0-0').split('-').map(Number);
  return (
    <div className={list ? 'lv-map listed' : 'lv-map'}>
      <div className="lv-grid" role="group" aria-label="Risks by likelihood and impact">
        <span className="lv-side" aria-hidden="true">Likelihood</span>
        {[5, 4, 3, 2, 1].map((y) => [
          <span key={`y${y}`} className="lv-y" aria-hidden="true">{LIKELIHOOD[y - 1]}</span>,
          ...[1, 2, 3, 4, 5].map((x) => {
            const at = `${y}-${x}`;
            const n = cells.get(at)?.length ?? 0;
            const z = zoneOf(y, x);
            return (
              <button key={at} type="button" className={`lv-cell${n > 2 && (z === 'med' || z === 'high') ? ' bright' : ''}`} disabled={!n} aria-pressed={now === at}
                aria-label={`${LIKELIHOOD[y - 1]}, ${IMPACT[x - 1]}: ${n} ${n === 1 ? 'risk' : 'risks'}, ${SEV[z].word} zone`}
                style={n ? { background: `rgba(${RGB[z]},${(0.3 + 0.16 * Math.min(n, 4)).toFixed(2)})` } : undefined}
                onClick={() => setChosen(now === at && !list ? null : at)}>{n || ''}</button>
            );
          }),
        ])}
        {IMPACT.map((w, k) => <span key={w} className="lv-x" style={{ '--at': k } as CSSProperties} aria-hidden="true">{w}</span>)}
        <span className="lv-foot" aria-hidden="true">Impact</span>
      </div>
      {(list || now) && (
        <section className="lv-in" aria-live="polite" aria-label="Risks in the chosen cell">
          <h3>{now ? `${LIKELIHOOD[l - 1]}, ${IMPACT[i - 1].toLowerCase()}` : 'No risks'}</h3>
          {now ? <ul>{inside.map((r) => <li key={r.id}><RiskRow r={r} /></li>)}</ul> : <p>No open risk matches this.</p>}
        </section>
      )}
    </div>
  );
}
const weight = (key: string) => { const [l, i] = key.split('-').map(Number); return l * i * 10 + Math.max(l, i); };

const RiskRow = ({ r }: { r: Risk }) => (
  <Link className="lv-row" to={r.to}>
    <SevGlyph level={LEVEL[r.level]} size={18} />
    <span className="lv-w"><b>{r.name}</b><small>{r.reach || r.entity}</small></span>
    <span className="lv-v"><b>{scoreText(r.score)}</b><small>{SEV[LEVEL[r.level]].word}</small></span><Chev />
  </Link>
);
