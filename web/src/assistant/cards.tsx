// The assistant's cards, drawn from the card data only: the server builds them from the
// engine's results, and nothing here reads a number out of the reply's text.
import { Link } from '../lib/router';
import { Icon } from '../ui/Icon';
import { KINDS, ago, fmtInt, levelOf, listWords, plural, scoreText, type EntityKind } from '../lib/format';
import type { Card, RiskCard, RisksCard, ScenarioCard, SourcesCard, Story, WebCard } from './api';

const LEVEL_VAR: Record<ReturnType<typeof levelOf>, string> = { low: 'var(--tx2)', med: 'var(--med-fill)', high: 'var(--high-fill)', crit: 'var(--crit-fill)' };
const LEVEL_NAME = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' } as const;
const LEVEL_KEY = { low: 'low', medium: 'med', high: 'high', critical: 'crit' } as const;
const KEY_NAME = { low: 'Low', med: 'Medium', high: 'High', crit: 'Critical' } as const;
/** A source's kind as words: "Google Sheet", "Table" (Composio). */
const SOURCE_KIND: Record<string, string> = { google_sheet: 'Google Sheet', composio_table: 'Table' };

/** A score in a ring (r 15.5, 3 px), the arc its share of 100, coloured by level (Low in the secondary text colour). */
export function ScoreRing({ score, level, size = 40, label }: { score: number | null; level?: Story['level'] | null; size?: number; label?: string }) {
  const key = level ? LEVEL_KEY[level] : score == null ? 'low' : levelOf(score);
  const C = 2 * Math.PI * 15.5;
  const share = score == null ? 0 : Math.max(0, Math.min(1, score / 100));
  return (
    <svg className="aring" width={size} height={size} viewBox="0 0 40 40" role="img" aria-label={label ?? (score == null ? 'No score' : `Score ${scoreText(score)} of 100, ${KEY_NAME[key]}`)}>
      <circle cx="20" cy="20" r="15.5" fill="none" stroke="var(--fill)" strokeWidth="3" />
      <circle cx="20" cy="20" r="15.5" fill="none" stroke={LEVEL_VAR[key]} strokeWidth="3" strokeLinecap="round" strokeDasharray={`${share * C} ${C}`} transform="rotate(-90 20 20)" />
      <text x="20" y="20" textAnchor="middle" dominantBaseline="central" className="tnum">{scoreText(score)}</text>
    </svg>
  );
}

/** "Formosa Microcircuits and 6 more", or "8 routes". */
export function reachText(s: Pick<Story, 'entity' | 'entity_count'>): string {
  const more = s.entity_count - 1;
  return more > 0 ? `${s.entity.name} and ${fmtInt(more)} more` : s.entity.name;
}

const placeOf = (s: Story) => s.place ?? s.title;

/** One story as a row: ring, place, what it reaches, chevron. Opens the risk. */
export function StoryRow({ s }: { s: Story }) {
  return (
    <Link to={`/risks/${s.id}`} className="arow" aria-label={`${placeOf(s)}, score ${scoreText(s.score)}, ${LEVEL_NAME[s.level]}. Reaches ${reachText(s)}.`}>
      <ScoreRing score={s.score} level={s.level} />
      <span className="at">
        <span className="ap">{placeOf(s)}</span>
        <span className="ar">{reachText(s)}</span>
      </span>
      <Icon name="chev" size={16} stroke={2} className="ach" />
    </Link>
  );
}

function RisksView({ c, limit, more }: { c: RisksCard; limit?: number; more?: boolean }) {
  const items = limit ? c.items.slice(0, limit) : c.items;
  const rest = Math.max(c.total, c.items.length) - items.length;
  return (
    <div className="acard">
      <div className="agroup" role="list" aria-label="Risks">
        {items.map((s) => (
          <div role="listitem" key={s.id}><StoryRow s={s} /></div>
        ))}
        {more && rest > 0 && (
          <div role="listitem">
            <Link to="/register" className="arow amorerow">
              <span className="at"><span className="ap">{fmtInt(rest)} more open {rest === 1 ? 'risk' : 'risks'}</span></span>
              <Icon name="chev" size={16} stroke={2} className="ach" />
            </Link>
          </div>
        )}
      </div>
      {c.left_out > 0 && (
        <Link
          to={c.left_out_by_category.length === 1 ? `/risks?category=${c.left_out_by_category[0].category}` : '/risks'}
          className="amore"
        >
          {fmtInt(c.left_out)} more in categories you don’t follow
          <Icon name="chev" size={14} stroke={2} />
        </Link>
      )}
    </div>
  );
}

export const likelyWord = (x: number) => (x < 0.2 ? 'Unlikely' : x < 0.4 ? 'Possible' : x < 0.6 ? 'Likely' : x < 0.8 ? 'Very likely' : 'Almost certain');
export const impactWord = (x: number) => (x < 0.25 ? 'Small' : x < 0.5 ? 'Moderate' : x < 0.75 ? 'Large' : 'Severe');

function RiskView({ c }: { c: RiskCard }) {
  const r = c.risk;
  const steps = (r.advice ?? '').split('\n').map((t) => t.trim()).filter(Boolean).slice(0, 3);
  return (
    <div className="acard">
      <div className="agroup"><StoryRow s={r} /></div>
      <dl className="akv">
        <div><dt>Likelihood</dt><dd>{likelyWord(r.likelihood)}</dd></div>
        <div><dt>Impact</dt><dd>{impactWord(r.impact)}</dd></div>
      </dl>
      {r.explanation && <p className="abody2">{r.explanation}</p>}
      {steps.length > 0 && (
        <ol className="asteps" aria-label="What to do">
          {steps.map((t, i) => <li key={i}>{t}</li>)}
        </ol>
      )}
      {r.evidence.length > 0 && (
        <ul className="aev" aria-label="Evidence">
          {r.evidence.slice(0, 3).map((e, i) => {
            const meta = [e.source, e.published_at ? ago(e.published_at) : null].filter(Boolean).join(' · ');
            return (
              <li key={i}>
                {e.url ? (
                  <a href={e.url} target="_blank" rel="noopener noreferrer" className="aevl">
                    <span className="aeh">{e.headline}</span>
                    {meta && <span className="aem">{meta}</span>}
                  </a>
                ) : (
                  <span className="aevl">
                    <span className="aeh">{e.headline}</span>
                    {meta && <span className="aem">{meta}</span>}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** "2 routes and 1 supplier get worse", from `entities_worse_by_kind`. */
export function worseText(by: Record<string, number>, total: number): string {
  const parts = Object.entries(by)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([kind, n]) => {
      const k = KINDS[kind as EntityKind];
      return k ? `${fmtInt(n)} ${n === 1 ? k.one.toLowerCase() : k.many}` : plural(n, kind);
    });
  if (!parts.length) return total > 0 ? `${plural(total, 'entity', 'entities')} get worse` : 'Nothing gets worse';
  const n = Object.values(by).reduce((a, b) => a + b, 0);
  return `${listWords(parts)} ${n === 1 ? 'gets' : 'get'} worse`;
}

const arrow = (a: number | null, b: number | null, f: (n: number) => string = fmtInt) => `${a == null ? '–' : f(a)} → ${b == null ? '–' : f(b)}`;

function ScenarioView({ c }: { c: ScenarioCard }) {
  if (c.status === 'failed') {
    return (
      <div className="acard">
        <p className="abody2"><b>{c.name}</b> did not run. {c.error ?? ''}</p>
      </div>
    );
  }
  return (
    <div className="acard">
      <div className="arings">
        <span className="aringc"><ScoreRing score={c.index.before} size={52} label={`Now: ${scoreText(c.index.before)}`} /><span>Now</span></span>
        <Icon name="chev" size={16} stroke={2} className="ach" />
        <span className="aringc"><ScoreRing score={c.index.after} size={52} label={`If ${c.name}: ${scoreText(c.index.after)}`} /><span>If {c.name}</span></span>
      </div>
      <dl className="akv">
        <div><dt>Stories</dt><dd className="tnum">{arrow(c.stories.before, c.stories.after)}</dd></div>
        <div><dt>Gets worse</dt><dd>{worseText(c.entities_worse_by_kind, c.entities_worse)}</dd></div>
      </dl>
      {c.top_changes.length > 0 && (
        <ul className="achg" aria-label="Biggest changes">
          {c.top_changes.slice(0, 3).map((t, i) => (
            <li key={`${t.entity_id}:${i}`}>
              <span className="at"><span className="ap">{t.entity_name}</span><span className="ar">{t.title}</span></span>
              <span className="tnum av">{arrow(t.before, t.after, (n) => scoreText(n))}</span>
            </li>
          ))}
        </ul>
      )}
      <Link to={`/scenarios?id=${c.scenario_id}`} className="b pri abtn">Open what-if</Link>
    </div>
  );
}

function SourcesView({ c }: { c: SourcesCard }) {
  return (
    <div className="acard">
      <div className="agroup" role="list" aria-label="Your data">
        {c.sources.map((s) => (
          <div role="listitem" key={s.id} className="asrc">
            <span className="at">
              <span className="ap">{s.name}</span>
              <span className="ar">{[SOURCE_KIND[s.kind] ?? s.kind, plural(s.entity_count, 'row')].join(' · ')}</span>
            </span>
            <span className="ar">{s.last_synced_at ? `Synced ${ago(s.last_synced_at)}` : 'Not synced yet'}</span>
          </div>
        ))}
      </div>
      <p className="asec">{c.feeds.line}</p>
    </div>
  );
}

/** The pages a live web search found: title, then site and date; each opens in a new tab. */
function WebView({ c }: { c: WebCard }) {
  if (!c.results.length) return null;
  return (
    <div className="acard">
      <ul className="aev" aria-label="From the web">
        {c.results.slice(0, 4).map((r) => (
          <li key={r.url}>
            <a href={r.url} target="_blank" rel="noopener noreferrer" className="aevl">
              <span className="aeh">{r.title}</span>
              <span className="aem">{[r.site, r.date ? ago(r.date) : null].filter(Boolean).join(' · ')}</span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function CardView({ card, limit, more }: { card: Card; limit?: number; more?: boolean }) {
  switch (card.kind) {
    case 'risks':
      return <RisksView c={card} limit={limit} more={more} />;
    case 'risk':
      return <RiskView c={card} />;
    case 'scenario':
      return <ScenarioView c={card} />;
    case 'sources':
      return <SourcesView c={card} />;
    case 'web':
      return <WebView c={card} />;
    default:
      return null;
  }
}
