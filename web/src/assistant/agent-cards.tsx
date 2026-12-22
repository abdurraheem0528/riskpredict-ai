// The cards for what the Agent did (docs/agent.md): a document it made, a task it scheduled, a note it saved, what
// changed, a change it proposes, and a page to open. They are drawn in the Agent's conversation, in the Risk
// manager's chat panel and in channel posts, so they read the workspace from hooks and size themselves to the room
// they get. A card is stored with its message, so where the thing can have changed since, it shows it as it is now.
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ShownContext } from '../screens/agent/side';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSession } from '../app/Session';
import { ApiError, errorText } from '../api/errors';
import { fmtDate, levelOf, scoreText } from '../lib/format';
import { Link } from '../lib/router';
import { SevGlyph, SEV } from '../screens/exec/parts';
import {
  agentKeys, documentPath, fetchFile, previewPath, saveFile, useMemory, useMemoryActions, useTaskActions, useTasks,
  type Change, type DocKind, type Format, type Result, type Task,
} from '../screens/agent/api';
import { exportChat } from '../screens/agent/chats';
import { AgentIcon, type AgentIconName } from '../screens/agent/icons';
import { EmailInCard } from '../screens/agent/views/EmailDraft';
import { MenuButton } from '../screens/agent/views/kit';
import { decideProposal, refreshAfter, type Message } from './api';
import type { S } from '../api/queries';
import './agent-cards.css';

export const FORMAT_NAME: Record<Format, string> = { pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', xlsx: 'Excel', csv: 'CSV', png: 'Picture (PNG)' };
export const KIND_NAME: Record<DocKind, string> = {
  executive_brief: 'Executive brief', board_deck: 'Board deck', risk_register: 'Risk register', supplier_report: 'Supplier report',
  mitigation_plan: 'Mitigation plan', compliance_report: 'Compliance report', scenario_report: 'Scenario report',
  continuity_plan: 'Continuity plan', incident_playbook: 'Incident playbook', supplier_comparison: 'Supplier comparison',
  financial_exposure: 'Financial exposure', research_report: 'Research report',
  risk_heatmap: 'Risk heat map', dashboard: 'Dashboard', supplier_email: 'Supplier email',
};
export const documentTo = (id: string) => `/agent?view=documents&id=${id}`;
export const taskTo = (id: string) => `/agent?view=tasks&id=${id}`;

const longDay = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
/** "today", "tomorrow", "Monday 28 December". */
export function dayWords(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(d) - midnight(now)) / 86_400_000);
  return days === 0 ? 'today' : days === 1 ? 'tomorrow' : longDay.format(d).replace(',', '');
}

function Card({ label, icon, title, sub, actions, children, quiet }: {
  label: string; icon: AgentIconName; title: ReactNode; sub?: ReactNode; actions?: ReactNode; children?: ReactNode; quiet?: boolean;
}) {
  return (
    <article className={`gc${quiet ? ' gc-quiet' : ''}`} aria-label={label}>
      <div className="gc-head">
        <span className="gc-tile"><AgentIcon name={icon} /></span>
        <div className="gc-tx"><h3 className="gc-t">{title}</h3>{sub && <p className="gc-s">{sub}</p>}</div>
        {actions && <div className="gc-acts">{actions}</div>}
      </div>
      {children}
    </article>
  );
}

const Problem = ({ children }: { children: ReactNode }) => <p className="gc-line" role="alert"><AgentIcon name="close" size={15} />{children}</p>;

// --- a document ----------------------------------------------------------------------------------

/** Downloads in the usual format; the others are one step away. */
export function DownloadButton({ formats, path }: { formats: Format[]; path: (format: Format) => string }) {
  const { workspace } = useSession();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async (format: Format) => {
    setBusy(true);
    setProblem(null);
    try {
      await saveFile(workspace.id, path(format));
    } catch (e) {
      setProblem(e instanceof ApiError && e.status === 404 ? 'This document is no longer there.' : `The file did not download. ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const [usual, ...others] = formats;
  return (
    <>
      <span className="gc-split">
        <button type="button" className="gc-btn" disabled={busy} aria-busy={busy} aria-label={`Download as ${FORMAT_NAME[usual]}`} onClick={() => void save(usual)}>
          {busy ? <span className="gc-spin" /> : <AgentIcon name="download" size={16} />}{FORMAT_NAME[usual]}
        </button>
        {others.length > 0 && (
          <MenuButton label="Other formats" className="gc-btn gc-more" disabled={busy}
            items={others.map((f) => ({ label: FORMAT_NAME[f], icon: 'download', run: () => void save(f) }))}>
            <AgentIcon name="down" size={16} /><span className="vh">Other formats</span>
          </MenuButton>
        )}
      </span>
      {problem && <span className="gc-problem" role="alert">{problem}</span>}
    </>
  );
}

/** The first page, drawn small from the document's PDF. Nothing is shown if it cannot be drawn. */
function FirstPage({ ws, id, version, title }: { ws: string; id: string; version: number; title: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    let left = false;
    void (async () => {
      const { openPdf } = await import('../screens/agent/views/pdf');
      const pdf = await openPdf((await fetchFile(ws, previewPath(id, version))).blob);
      if (!left && canvas.current) {
        await pdf.draw(1, canvas.current, 220);
        setDrawn(true);
      }
      pdf.close();
    })().catch(() => undefined);
    return () => { left = true; };
  }, [ws, id, version]);
  return (
    <div className="gc-page" hidden={!drawn}>
      <Link to={documentTo(id)} aria-label={`Open ${title}`}><canvas ref={canvas} role="img" aria-label={`First page of ${title}`} /></Link>
    </div>
  );
}

export function DocumentCard({ c }: { c: S['AssistantDocumentCard'] }) {
  const beside = useContext(ShownContext);
  const d = c.document;
  const { workspace } = useSession();
  const qc = useQueryClient();
  // A newer version than the one on screen beside the chat: fetch it again.
  useEffect(() => { void qc.invalidateQueries({ queryKey: agentKeys.docs(workspace.id) }); }, [qc, workspace.id, d.id, d.version]);
  return (
    <Card label={`Document: ${d.title}`} icon={d.kind} title={d.title} sub={c.change ? `Version ${d.version}: ${c.change}` : d.summary}
      actions={<>
        <Link to={documentTo(d.id)} className="gc-btn">{beside(documentTo(d.id)) ? 'Showing on the right' : 'Open'}</Link>
        {/* The version this answer is about: its summary is the one shown here. */}
        <DownloadButton formats={d.formats} path={(f) => documentPath(d.id, f, d.version)} />
      </>}>
      {d.kind === 'supplier_email' && <EmailInCard ws={workspace.id} id={d.id} version={d.version} />}
      {d.formats.includes('pdf') && <FirstPage ws={workspace.id} id={d.id} version={d.version} title={d.title} />}
    </Card>
  );
}

// --- a task --------------------------------------------------------------------------------------

/** What a task will do next, or where a watch stands now. */
export function taskNow(t: Task): string | null {
  switch (t.run?.state) {
    case 'waiting': return 'Waiting to start';
    case 'running': return t.run.steps[t.run.steps.length - 1] ?? 'Working';
    case 'approval': return 'Waiting for your approval';
    case 'failed': return t.run.error ?? 'It did not finish';
    case 'stopped': return 'Stopped';
  }
  if (t.state === 'done') return 'Finished';
  if (t.state === 'paused') return 'Paused';
  if (t.kind === 'job') return t.next_run_at ? `Next: ${dayWords(t.next_run_at)}` : null;
  if (t.kind === 'report') return t.next_run_at ? `Next: ${dayWords(t.next_run_at)}` : null;
  const w = t.watch;
  if (w?.current == null) return null;
  if (w.target === 'source') return w.current < 1 ? 'Updated within the hour' : `Updated ${Math.round(w.current)} ${Math.round(w.current) === 1 ? 'hour' : 'hours'} ago`;
  return `Now ${scoreText(w.current)}`;
}

export function TaskCard({ c }: { c: S['AssistantTaskCard'] }) {
  const { workspace } = useSession();
  const list = useTasks(workspace.id);
  const act = useTaskActions(workspace.id);
  const [result, setResult] = useState<Result | null>(null);
  const now = list.data?.items.find((t) => t.id === c.task.id);
  const gone = list.isSuccess && !list.isFetching && !now;
  const t = now ?? c.task;
  const icon = t.kind === 'report' ? 'calendar' : t.kind === 'job' ? 'tasks' : 'watch';
  const going = t.run?.state === 'running' || t.run?.state === 'waiting';
  const failed = t.run?.state === 'failed';
  if (gone) return <Card quiet label={`Task: ${t.title}`} icon={icon} title={t.title} sub="This task was deleted." />;
  const run = () => act.run.mutate(t.id, {
    onSuccess: (r) => {
      setResult(r);
      act.read.mutate([r.id]); // it is on screen: not news any more
    },
  });
  const error = act.run.error ?? act.update.error ?? act.stop.error;
  return (
    <Card label={`Task: ${t.title}`} icon={icon} title={t.title} sub={[t.summary, taskNow(t)].filter(Boolean).join(' · ')}
      actions={<>
        {going && <button type="button" className="gc-btn" onClick={() => act.stop.mutate(t.id)} disabled={act.stop.isPending}>Stop</button>}
        {!going && (t.state !== 'done' || failed) && (
          <button type="button" className="gc-btn" onClick={run} disabled={act.run.isPending} aria-busy={act.run.isPending}>
            {act.run.isPending && <span className="gc-spin" />}{act.run.isPending ? 'Running' : t.kind === 'watch' ? 'Check now' : failed ? 'Retry' : 'Run now'}
          </button>
        )}
        {t.state !== 'done' && !(t.kind === 'job' && !t.job?.cadence) && (
          <button type="button" className="gc-btn" disabled={act.update.isPending}
            onClick={() => act.update.mutate({ id: t.id, state: t.state === 'paused' ? 'active' : 'paused' })}>{t.state === 'paused' ? 'Resume' : 'Pause'}</button>
        )}
        <Link to={taskTo(t.id)} className="gc-btn">Open</Link>
      </>}>
      {error && !act.run.isPending && !failed && <Problem>{errorText(error)}</Problem>}
      {result && !error && (
        <p className="gc-line" role="status">
          <AgentIcon name={result.status === 'done' ? 'check' : 'close'} size={15} />
          <span>{result.headline}</span>
          {result.document_id ? <Link to={documentTo(result.document_id)}>Open document</Link> : result.risk_id ? <Link to={`/risks/${result.risk_id}`}>Open risk</Link> : null}
        </p>
      )}
    </Card>
  );
}

// --- a note --------------------------------------------------------------------------------------

export function NoteCard({ c }: { c: S['AssistantNoteCard'] }) {
  const { workspace } = useSession();
  const memory = useMemory(workspace.id);
  const act = useMemoryActions(workspace.id);
  // What the person just did here, until the list says the same.
  const [mine, setMine] = useState<boolean | null>(null);
  const kept = memory.data?.items.find((n) => n.id === c.note.id || n.text === c.note.text);
  const saved = mine ?? (memory.data && !memory.isFetching ? !!kept : !c.removed);
  const busy = act.add.isPending || act.remove.isPending;
  const error = act.add.error ?? act.remove.error;
  const save = () => act.add.mutate(c.note.text, { onSuccess: () => setMine(true) });
  const forget = () => act.remove.mutate(kept?.id ?? c.note.id, { onSuccess: () => setMine(false) });
  const title = saved ? (c.removed ? 'Remembered again' : 'Remembered') : c.removed ? 'Forgotten' : 'No longer remembered';
  return (
    <Card quiet={!saved} label={`${title}: ${c.note.text}`} icon="memory" title={title} sub={c.note.text}
      actions={saved === !c.removed
        ? <button type="button" className="gc-btn" disabled={busy} onClick={c.removed ? save : forget}>Undo</button>
        : !saved && <button type="button" className="gc-btn" disabled={busy} onClick={save}>Remember</button>}>
      {error && <Problem>{errorText(error)}</Problem>}
      {saved && memory.data && !memory.data.enabled && (
        <p className="gc-line"><span>Memory is off, so this is not used yet.</span><Link to="/agent?view=memory">Open Memory</Link></p>
      )}
    </Card>
  );
}

// --- what changed --------------------------------------------------------------------------------

function Score({ score }: { score: number }) {
  return <span className="gc-score"><SevGlyph level={levelOf(score)} size={15} /><span>{scoreText(score)}</span></span>;
}

const step = (x: Change) => Math.abs(Math.round(x.after ?? 0) - Math.round(x.before ?? 0));
const CHANGE = {
  new: () => 'New', up: (x: Change) => (step(x) ? `Up ${step(x)}` : 'Up slightly'), down: (x: Change) => (step(x) ? `Down ${step(x)}` : 'Down slightly'), closed: () => 'Closed',
} as const;

function ChangeRow({ kind, x }: { kind: keyof typeof CHANGE; x: Change }) {
  const what = CHANGE[kind](x);
  const words = (n: number) => `${scoreText(n)} ${SEV[levelOf(n)].word}`;
  const said = x.before != null && x.after != null ? `from ${words(x.before)} to ${words(x.after)}` : x.after != null ? `now ${words(x.after)}` : x.before != null ? `was ${words(x.before)}` : '';
  return (
    <li>
      <Link to={`/risks/${x.risk_id}`} className="gc-row" aria-label={`${x.name}, ${x.entity}. ${[what, said].filter(Boolean).join(', ')}.`}>
        <span className="gc-tx"><b>{x.name}</b><small>{what} · {x.entity}</small></span>
        <span className="gc-move">
          {x.before != null && <Score score={x.before} />}
          {x.before != null && x.after != null && <AgentIcon name="arrow" size={14} />}
          {x.after != null && <Score score={x.after} />}
        </span>
        <AgentIcon name="right" size={16} />
      </Link>
    </li>
  );
}

export function ChangesCard({ c }: { c: S['AssistantChangesCard'] }) {
  const x = c.changes;
  const rows = (['new', 'up', 'down', 'closed'] as const).flatMap((kind) => x[kind].map((item) => ({ kind, item })));
  const rest = x.total - rows.length;
  return (
    <article className="gc" aria-label={`What changed since ${fmtDate(x.since)}`}>
      <h3 className="gc-lead">{x.text}</h3>
      {rows.length > 0 && (
        <ul className="gc-rows">
          {rows.map(({ kind, item }) => <ChangeRow key={`${kind}:${item.risk_id}`} kind={kind} x={item} />)}
          {rest > 0 && <li><Link to="/register" className="gc-row gc-rest"><span className="gc-tx"><b>{rest} more {rest === 1 ? 'change' : 'changes'}</b></span><AgentIcon name="right" size={16} /></Link></li>}
        </ul>
      )}
    </article>
  );
}

// --- a proposal ----------------------------------------------------------------------------------

/**
 * A change other people see. Nothing happens until Confirm. `message` and `index` say where the card is stored;
 * without them (a card shown away from its conversation) it only says what was proposed.
 */
export function ProposalCard({ c, message, index, onMessage, decideWith }: {
  c: S['AssistantProposalCard']; message?: string; index?: number; onMessage?: (m: Message) => void;
  /** A card that is not on a chat message (a channel's post) says how it is decided. */
  decideWith?: (decision: 'confirm' | 'dismiss', items?: number[]) => Promise<S['AssistantProposalCard']>;
}) {
  const { workspace } = useSession();
  const qc = useQueryClient();
  const [now, setNow] = useState(c);
  useEffect(() => setNow(c), [c]);
  const outcome = useRef<HTMLDivElement & HTMLParagraphElement>(null);
  // Rows the person has unticked. Everything starts ticked.
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const items = now.items ?? [];
  const ticked = items.map((_, i) => i).filter((i) => !off.has(i));
  const tick = (i: number) => setOff((was) => {
    const next = new Set(was);
    if (!next.delete(i)) next.add(i);
    return next;
  });
  const decide = useMutation({
    mutationFn: async (decision: 'confirm' | 'dismiss') => {
      const rows = decision === 'confirm' && items.length ? ticked : undefined;
      if (decideWith) return { card: await decideWith(decision, rows), m: undefined };
      const m = await decideProposal(workspace.id, message!, index!, decision, rows);
      const card = m.cards?.[index!];
      return { card: card?.kind === 'proposal' ? card : undefined, m };
    },
    onSuccess: ({ card, m }) => {
      if (card) setNow(card);
      if (m) onMessage?.(m);
      if (card?.state === 'done') void refreshAfter(qc, workspace.id, { risks: card.action !== 'channel_post' });
      requestAnimationFrame(() => outcome.current?.focus());
    },
  });
  const pending = decide.isPending ? decide.variables : null;
  const tasks = now.action === 'tasks' || now.action === 'task_change';
  const icon = now.action === 'channel_post' ? 'channel' : tasks ? 'tasks' : 'approve';
  const open = now.state === 'proposed' && (!!decideWith || (message !== undefined && index !== undefined));
  // The button says how many are ticked.
  const confirm = now.action === 'tasks' && items.length ? (ticked.length > 1 ? `Add ${ticked.length} tasks` : ticked.length ? 'Add task' : 'Add tasks') : now.confirm_label;
  return (
    <article className={`gc gc-ask${now.state === 'dismissed' ? ' gc-quiet' : ''}`} aria-label={`${now.state === 'proposed' ? 'To confirm' : now.state === 'done' ? now.done_label : 'Not done'}: ${now.title}`}>
      <div className="gc-head">
        <span className="gc-tile"><AgentIcon name={icon} /></span>
        <div className="gc-tx"><h3 className="gc-t">{now.title}</h3>
          {now.state === 'dismissed' ? <p className="gc-s" ref={outcome} tabIndex={-1} role="status">Not done{now.by ? `, dismissed by ${now.by}` : ''}. Nothing was changed.</p>
            : now.detail && <p className="gc-detail">{now.detail}</p>}
          {now.state === 'elsewhere' && <p className="gc-s">This is still waiting in the original chat.</p>}</div>
      </div>
      {items.length > 0 && now.state !== 'dismissed' && (
        <ul className="gc-picks" aria-label={now.state === 'proposed' ? 'What will be added' : 'What happened'}>
          {items.map((item, i) => (
            <ProposalRow key={i} item={item} on={!off.has(i)} tick={open && items.length > 1 ? () => tick(i) : undefined} busy={!!pending} />
          ))}
        </ul>
      )}
      {decide.isError && <Problem>{errorText(decide.error)}</Problem>}
      {open ? (
        <div className="gc-foot">
          <button type="button" className="gc-btn gc-pri" disabled={!!pending || (items.length > 0 && !ticked.length)} aria-busy={pending === 'confirm'} onClick={() => decide.mutate('confirm')}>
            {pending === 'confirm' && <span className="gc-spin" />}{decide.isError && decide.variables === 'confirm' && !items.length ? 'Try again' : confirm}
          </button>
          <button type="button" className="gc-btn" disabled={!!pending} onClick={() => decide.mutate('dismiss')}>Not now</button>
        </div>
      ) : now.state === 'done' && (
        <div className="gc-foot" ref={outcome} tabIndex={-1} role="status">
          <span className="gc-done"><AgentIcon name="check" size={16} stroke={2} />{now.done_label}{now.by ? ` by ${now.by}` : ''}</span>
          {now.link && <Link to={now.link.to} className="gc-btn">{now.link.label}</Link>}
        </div>
      )}
    </article>
  );
}

type ProposalItem = NonNullable<S['AssistantProposalCard']['items']>[number];

/** One thing a card will do: a tick before the click, what happened to it after. */
function ProposalRow({ item, on, tick, busy }: { item: ProposalItem; on: boolean; tick?: () => void; busy: boolean }) {
  const said = item.state ? item.note ?? { done: 'Added', skipped: 'Left out', already: 'Already on the list' }[item.state] : null;
  const words = <span className="gc-tx"><b>{item.title}</b>{item.detail && <small>{item.detail}</small>}{said && <small className="gc-said">{said}</small>}</span>;
  return (
    <li className={item.state === 'skipped' || (tick && !on) ? 'gc-off' : undefined}>
      {tick ? (
        <button type="button" role="checkbox" aria-checked={on} className="gc-pick" disabled={busy} onClick={tick}>
          <i>{on && <AgentIcon name="check" size={13} stroke={2.6} />}</i>{words}
        </button>
      ) : (
        <div className="gc-pick"><i className="gc-plain">{item.state === 'done' && <AgentIcon name="check" size={16} stroke={2} />}</i>{words}</div>
      )}
      {item.link && <Link to={item.link.to} className="gc-go" aria-label={`${item.link.label}: ${item.title}`}><AgentIcon name="right" size={16} /></Link>}
    </li>
  );
}

// --- the team's tasks ----------------------------------------------------------------------------

export function TeamTasksCard({ c }: { c: S['AssistantTeamTasksCard'] }) {
  const rest = c.total - c.rows.length;
  return (
    <article className="gc" aria-label={c.title}>
      <h3 className="gc-lead">{c.title}</h3>
      <ul className="gc-rows">
        {c.rows.map((r, i) => (
          <li key={i}>
            <Link to={r.link.to} className="gc-row">
              <span className="gc-tx"><b>{r.title}</b>
                <small>{r.person} · <span className={r.late ? 'gc-late' : undefined}>{r.day}</span>{r.about && ` · ${r.about}`}</small></span>
              <AgentIcon name="right" size={16} />
            </Link>
          </li>
        ))}
      </ul>
      {rest > 0 && <p className="gc-line"><span>{rest} more not shown. Ask for one person’s tasks, or only the late ones.</span></p>}
    </article>
  );
}

// --- suppliers side by side ----------------------------------------------------------------------

/** One column each. A riskier value says so in a word, so it is not told by colour alone. */
export function ComparisonCard({ c }: { c: S['AssistantComparisonCard'] }) {
  const names = c.columns.map((x) => x.name).join(', ');
  return (
    <article className="gc" aria-label={`Comparison of ${names}`}>
      <div className="gc-scroll" role="region" aria-label={`Comparison of ${names}, as a table`} tabIndex={0}>
        <table className="gc-table">
          <thead>
            <tr>
              <td />
              {c.columns.map((x) => <th key={x.name} scope="col"><Link to={x.link.to}>{x.name}</Link></th>)}
            </tr>
          </thead>
          <tbody>
            {c.rows.map((row) => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                {row.values.map((v, i) => {
                  const marked = row.marked.includes(i) && !!row.word;
                  return (
                    <td key={i} className={v === 'Not set' ? 'gc-unset' : undefined}>
                      {v}{marked && <span className="gc-mark"><AgentIcon name="warning" size={13} />{row.word}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </article>
  );
}

// --- a page to open ------------------------------------------------------------------------------

export function OpenCard({ c }: { c: S['AssistantOpenCard'] }) {
  const shown = useContext(ShownContext)(c.link.to);
  const { workspace } = useSession();
  const [failed, setFailed] = useState<string | null>(null);
  const file = new URL(c.link.to, window.location.origin).searchParams;
  const format = file.get('export') as 'pdf' | 'docx' | 'txt' | null;
  const chat = file.get('chat');
  if (format && chat) {
    return <><p className="gc-open"><button type="button" className="gc-btn gc-pri" onClick={() => { setFailed(null); exportChat(workspace.id, chat, format).catch((e) => setFailed(errorText(e))); }}>{c.link.label}<AgentIcon name="download" size={16} stroke={2} /></button></p>
      {failed && <Problem>{failed}</Problem>}</>;
  }
  return <p className="gc-open">
    <Link to={c.link.to} className={shown ? 'gc-btn gc-shown' : 'gc-btn gc-pri'}>{shown ? 'Showing on the right' : c.link.label}<AgentIcon name="arrow" size={16} stroke={2} /></Link>
  </p>;
}
