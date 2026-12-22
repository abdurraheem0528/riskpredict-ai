// The assistant's cards, drawn from the card data only: the server builds them from the
// engine's results, and nothing here reads a number out of the reply's text.
import { createContext, Fragment, useContext } from 'react';
import { ShownContext } from '../screens/agent/side';
import { Link } from '../lib/router';
import { Icon } from '../ui/Icon';
import { AgentIcon } from '../screens/agent/icons';
import { Said } from './say';
import { money } from '../screens/exec/model';
import { spendOf } from '../map/straits';
import { IMPACT, KINDS, LIKELIHOOD, ago, feedName, fmtDate, fmtInt, levelOf, listWords, outOf5, placePhrase, plural, scoreText, type EntityKind } from '../lib/format';
import { ChangesCard, ComparisonCard, DocumentCard, NoteCard, OpenCard, ProposalCard, TaskCard, TeamTasksCard } from './agent-cards';
import type { Card, Message, RiskCard, RisksCard, ScenarioCard, SourcesCard, Story, WebCard } from './api';

const LEVEL_VAR: Record<ReturnType<typeof levelOf>, string> = { low: 'var(--tx2)', med: 'var(--med-fill)', high: 'var(--high-fill)', crit: 'var(--crit-fill)' };
const LEVEL_NAME = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' } as const;
const LEVEL_KEY = { low: 'low', medium: 'med', high: 'high', critical: 'crit' } as const;
const KEY_NAME = { low: 'Low', med: 'Medium', high: 'High', crit: 'Critical' } as const;
/** A source's kind as words: "Google Sheet", "Table" (Composio), "Uploaded file". */
const SOURCE_KIND: Record<string, string> = { google_sheet: 'Google Sheet', composio_table: 'Table', upload: 'Uploaded file' };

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

/**
 * In the Agent a risk is called what the Risks list calls it ("Shipping through the Taiwan Strait"): two risks in
 * one country would otherwise both read "China". The map panel names the place, as its design board does.
 */
export const AppNames = createContext(false);
/** The app's name for a risk. A card stored before the server sent one builds it here. */
const appName = (s: Story) => s.name ?? placePhrase(s.category, s.where, { fallback: s.title });

/** One story as a row: ring, place, what it reaches, chevron. Opens the risk. */
export function StoryRow({ s }: { s: Story }) {
  const app = useContext(AppNames);
  const name = app ? appName(s) : s.place ?? s.title;
  return (
    <Link to={`/risks/${s.id}`} className="arow" aria-label={`${name}, score ${scoreText(s.score)}, ${LEVEL_NAME[s.level]}. Reaches ${reachText(s)}.`}>
      <ScoreRing score={s.score} level={s.level} />
      <span className="at">
        <span className="ap">{name}</span>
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

/** Evidence without a public URL is still readable, but never looks like a link. */
function ReportRow({ title, meta, url }: { title: string; meta: string; url: string | null }) {
  const label = <>
    <Icon name="register" size={16} />
    <span className="at">
      <span className="aeh">{title}</span>
      {meta && <span className="aem">{meta}</span>}
    </span>
  </>;
  return url ? (
    <a className="aevl" href={url} target="_blank" rel="noopener noreferrer">
      {label}<Icon name="expand" size={14} />
    </a>
  ) : <span className="aevl">{label}</span>;
}

function RiskView({ c }: { c: RiskCard }) {
  const r = c.risk;
  const app = useContext(AppNames);
  const spend = spendOf(r.entity.annual_spend);
  const annual = spend != null && r.entity.spend_currency ? `, ${money(spend, r.entity.spend_currency)} a year` : '';
  const steps = (r.advice ?? '').split('\n').map((t) => t.trim()).filter(Boolean).slice(0, 3);
  return (
    <article className="acard aanswer" aria-label="Risk answer">
      <Link to={`/risks/${r.id}`} className="arow">
        <ScoreRing score={r.score} level={r.level} size={38} />
        <span className="at"><span className="ap">{app ? appName(r) : r.title}</span>
          <span className="ar">{LEVEL_NAME[r.level]} · {r.entity.name}{annual}</span>
        </span>
        <Icon name="chev" size={14} className="ach" />
      </Link>
      <dl className="akv">
        <div><dt>Likelihood</dt><dd>{LIKELIHOOD[outOf5(r.likelihood) - 1]}</dd></div>
        <div><dt>Impact</dt><dd>{IMPACT[outOf5(r.impact) - 1]}</dd></div>
      </dl>
      {r.explanation && <p className="abody2">{r.explanation}</p>}
      {steps.length > 0 && (
        <>
          <h3 className="acard-sub">What to do</h3>
          <ol className="asteps" aria-label="What to do">
            {steps.map((t, i) => <li key={i}>{t}</li>)}
          </ol>
        </>
      )}
      {r.evidence.length > 0 && (
        <>
          <h3 className="acard-sub">Evidence</h3>
          <ul className="aev" aria-label="Evidence">
            {r.evidence.slice(0, 3).map((e, i) => (
              <li key={i}><ReportRow title={e.headline} url={e.url}
                meta={[app && e.source ? feedName(e.source) : e.source, e.published_at ? ago(e.published_at) : null].filter(Boolean).join(' · ')} /></li>
            ))}
          </ul>
        </>
      )}
    </article>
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

function WhatIfLink({ to }: { to: string }) {
  const shown = useContext(ShownContext)(to);
  return <Link to={to} className="b pri abtn">{shown ? 'Showing on the right' : 'Open what-if'}</Link>;
}

function ScenarioView({ c }: { c: ScenarioCard }) {
  const app = useContext(AppNames);
  if (c.status === 'failed') {
    return (
      <div className="acard">
        <p className="abody2"><b>{c.name}</b> did not run. {c.error ?? ''}</p>
      </div>
    );
  }
  return (
    <article className="acard asc-result" aria-label="What-if result">
      <h3>{`If ${c.name}`}</h3>
      <div className="arings">
        <span className="aringc">
          <ScoreRing score={c.index.before} size={44} label={`Now: ${scoreText(c.index.before)}`} />
          <span><strong>Risk index now</strong><small>{c.index.before == null ? 'Not scored' : KEY_NAME[levelOf(c.index.before)]}</small></span>
        </span>
        <Icon name="chev" size={16} stroke={2} className="ach" aria-hidden="true" />
        <span className="aringc">
          <ScoreRing score={c.index.after} size={44} label={`If ${c.name}: ${scoreText(c.index.after)}`} />
          <span><strong>If this happens</strong><small>{c.index.after == null ? 'Not scored' : KEY_NAME[levelOf(c.index.after)]}</small></span>
        </span>
      </div>
      <p className="asc-note">The risk index averages exposure across your entities, weighted by how critical each one is.</p>
      <dl className="akv">
        <div><dt>Stories</dt><dd className="tnum">{arrow(c.stories.before, c.stories.after)}</dd></div>
        <div><dt>Gets worse</dt><dd>{worseText(c.entities_worse_by_kind, c.entities_worse)}</dd></div>
      </dl>
      {c.top_changes.length > 0 && (
        <ul className="achg" aria-label="Biggest changes">
          {c.top_changes.slice(0, 3).map((t, i) => (
            <li key={`${t.entity_id}:${i}`}>
              <span className="at">
                <span className="ap">{t.entity_name}</span>
                <span className="ar">{t.before != null && t.after != null ? `${KEY_NAME[levelOf(t.before)]} → ${KEY_NAME[levelOf(t.after)]}`
                  : app && t.after != null ? `New risk, ${KEY_NAME[levelOf(t.after)]}` : t.title}</span>
              </span>
              <span className="tnum asc-value">{app && t.before == null ? scoreText(t.after) : arrow(t.before, t.after, (n) => scoreText(n))}</span>
            </li>
          ))}
        </ul>
      )}
      <WhatIfLink to={`/scenarios?id=${c.scenario_id}`} />
    </article>
  );
}

/** The Agent says "updated"; the map panel keeps its own word. */
function syncLabel(s: SourcesCard['sources'][number], app: boolean) {
  if (s.status === 'error') return app ? 'Update failed' : 'Sync failed';
  if (s.status === 'paused') return 'Paused';
  if (s.status === 'mapping_suggested') return 'Needs review';
  if (!s.last_synced_at) return app ? 'Not updated yet' : 'Not synced yet';
  return `${app ? 'Updated' : 'Synced'} ${ago(s.last_synced_at)}`;
}

function SourcesView({ c }: { c: SourcesCard }) {
  const app = useContext(AppNames);
  return (
    <article className="acard aanswer" aria-label="Sources">
      <h3>Your sources</h3>
      <div className="agroup" role="list" aria-label="Your data">
        {c.sources.map((s) => (
          <div role="listitem" key={s.id}>
            <Link className="asrc" to={s.status === 'mapping_suggested' ? `/sources/${s.id}/confirm` : '/connect'}>
              <span className="at">
                <span className="ap">{s.name}</span>
                <span className="ar">{[SOURCE_KIND[s.kind] ?? s.kind, plural(s.entity_count, 'row')].join(' · ')}</span>
              </span>
              <span className="ar">{syncLabel(s, app)}</span>
              <Icon name="chev" size={14} className="ach" />
            </Link>
          </div>
        ))}
      </div>
      <p className="asec">{c.feeds.line}</p>
    </article>
  );
}

/** The pages a live web search found: title, then site and date; each opens in a new tab. */
function WebView({ c }: { c: WebCard }) {
  if (!c.results.length) return null;
  return (
    <article className="acard aanswer" aria-label="Web results">
      <h3>From the web</h3>
      <ul className="aev" aria-label="From the web">
        {c.results.slice(0, 4).map((r) => (
          <li key={r.url}>
            <ReportRow title={r.title} url={r.url}
              meta={[r.site, r.date ? ago(r.date) : null].filter(Boolean).join(' · ')} />
          </li>
        ))}
      </ul>
    </article>
  );
}

/** A chat or one answer, copied to a channel as it was then. */
function ConversationView({ c }: { c: Extract<Card, { kind: 'conversation' }> }) {
  const n = c.messages.length;
  return (
    <article className="gc">
      <div className="gc-head">
        <span className="gc-tile"><AgentIcon name="chats" /></span>
        <div className="gc-tx"><h3 className="gc-t">{c.title}</h3><p className="gc-s">{n === 1 ? 'One answer' : `${n} messages`} shared by {c.by}, as it was {fmtDate(c.at)}</p></div>
      </div>
      <details className="gc-copy">
        <summary>Read it</summary>
        {c.left_out > 0 && <p className="gc-s">{c.left_out} earlier messages are not in this copy.</p>}
        {c.messages.map((m, i) => (
          <div key={i} className="gc-said">
            <b>{m.who}</b>
            {m.mine ? <p>{m.text}</p> : <Said text={m.text} />}
            {m.notes.map((note) => <p key={note} className="gc-s">{note}</p>)}
            {!!m.sources.length && <p className="gc-s">Sources: {m.sources.map((s, j) => <Fragment key={s.url}>{j > 0 && ', '}<a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a></Fragment>)}</p>}
          </div>
        ))}
      </details>
    </article>
  );
}

/**
 * One card. A proposal can only be confirmed where it was made: pass the message's id, the card's position in its
 * `cards`, and `onMessage` to keep the message as it is after the decision.
 */
export function CardView({ card, limit, more, message, index, onMessage }: {
  card: Card; limit?: number; more?: boolean; message?: string; index?: number; onMessage?: (m: Message) => void;
}) {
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
    case 'document':
      return <DocumentCard c={card} />;
    case 'task':
      return <TaskCard c={card} />;
    case 'note':
      return <NoteCard c={card} />;
    case 'changes':
      return <ChangesCard c={card} />;
    case 'team_tasks':
      return <TeamTasksCard c={card} />;
    case 'comparison':
      return <ComparisonCard c={card} />;
    case 'proposal':
      return <ProposalCard c={card} message={message} index={index} onMessage={onMessage} />;
    case 'open':
      return <OpenCard c={card} />;
    case 'conversation':
      return <ConversationView c={card} />;
    default:
      return null;
  }
}
