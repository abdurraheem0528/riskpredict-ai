// Tasks: the work the Agent has been given. Running, Scheduled, Needs approval, Monitoring,
// Completed and Failed, then the team's own tasks and what the Agent tells you by itself. The
// chosen one is beside the list with its steps, its answer and every action; on a phone it is its
// own page.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSession } from '../../../app/Session';
import { useToast } from '../../../app/Toast';
import { ApiError, errorText } from '../../../api/errors';
import { documentTo, KIND_NAME, ProposalCard, taskTo } from '../../../assistant/agent-cards';
import { Said } from '../../../assistant/say';
import { scoreText } from '../../../lib/format';
import { Link, navigate, useLocation } from '../../../lib/router';
import { viewTo } from '../place';
import { refreshAgent, timeZone, useBoard, useTask, useTaskActions, useTasks, useUpdates, type Board, type Result, type Run, type Task, type TaskDetail, type TaskInput, type Updates } from '../api';
import { Btn, Choose, Confirm, FormError, IconBtn, Level, LimitScale, Nothing, SkeletonRows, Spin, Sym, Trouble, scrollerOf, usePhone, useWide, type Choice, type SymbolName } from './kit';
import { TaskSheet, type Start } from './TaskSheet';
import { clockText, dayGap, hoursText, inSentence, levelWord, shortWhen, theKind, when, zoneName } from './words';
import './tasks.css';

const LIST = '/agent?view=tasks';
const SHORT = 4;
/** Three to start with; one click makes each. */
const READY: { icon: SymbolName; title: string; text: string; input: () => TaskInput }[] = [
  { icon: 'executive_brief', title: 'A brief every Monday', text: 'An executive brief at 9:00 am, ready when the week starts',
    input: () => ({ title: 'Monday executive brief', report: { document: 'executive_brief', cadence: 'weekly', weekday: 0, time: '09:00', timezone: timeZone() } }) },
  { icon: 'watch', title: 'Tell me when a risk turns high', text: 'A new result as soon as any risk reaches 60',
    input: () => ({ title: 'Any risk at 60', watch: { target: 'any_risk', threshold: 60 } }) },
  { icon: 'board_deck', title: 'Board slides every month', text: 'A board deck on the 1st at 8:00 am',
    input: () => ({ title: 'Monthly board deck', report: { document: 'board_deck', cadence: 'monthly', month_day: 1, time: '08:00', timezone: timeZone() } }) },
];

type Section = 'Running' | 'Scheduled' | 'Needs approval' | 'Monitoring' | 'Completed' | 'Failed';
const SECTIONS: Section[] = ['Running', 'Scheduled', 'Needs approval', 'Monitoring', 'Completed', 'Failed'];
const TEAM = 'Your team’s tasks';

const going = (r: Run | null | undefined) => r?.state === 'running' || r?.state === 'waiting';
function sectionOf(t: Task): Section {
  if (going(t.run)) return 'Running';
  if (t.run?.state === 'failed' || (!t.job && t.last_result?.status === 'failed')) return 'Failed';
  if (t.state === 'done') return t.run?.state === 'approval' ? 'Needs approval' : 'Completed';
  return t.kind === 'watch' ? 'Monitoring' : 'Scheduled';
}
/** A job to do once, right away, has nothing coming that could be paused. */
const rightAway = (t: Task) => t.kind === 'job' && !t.job?.cadence;
/** How it went last time, in one line. */
function lastLine(t: Task): string | null {
  switch (t.run?.state) {
    case 'waiting': return 'Waiting to start';
    case 'running': return t.run.steps[t.run.steps.length - 1] ?? 'Working';
    case 'approval': return 'Waiting for your approval';
    case 'failed': return t.run.error ?? 'It did not finish';
    case 'stopped': return 'Stopped';
    // What became of its card comes first: the headline was written before anyone had answered.
    default: return [t.run?.outcome, t.last_result?.headline].filter(Boolean).join(' · ') || null;
  }
}

export function TasksView() {
  const { workspace } = useSession();
  const ws = workspace.id;
  const { query } = useLocation();
  const id = query.get('id');
  const wide = useWide();
  const phone = usePhone();
  const tasks = useTasks(ws);
  const board = useBoard(ws);
  const act = useTaskActions(ws);
  const [own, setSheet] = useState<{ task?: Task; start?: Start } | null>(null);
  const [asking, setAsking] = useState<Task | null>(null);
  const [only, setOnly] = useState('All');

  // A link can open the sheet with something in it: a line, a chat to repeat, a document to renew.
  const fresh = query.get('new');
  const sheet = own ?? (fresh ? { start: { kind: fresh === 'report' || fresh === 'watch' ? fresh : 'job', text: query.get('text') ?? undefined, chat: query.get('chat') ?? undefined, document: query.get('document') ?? undefined } as Start } : null);
  const closeSheet = () => {
    setSheet(null);
    if (fresh) navigate(LIST, { replace: true });
  };

  const items = tasks.data?.items ?? [];
  const approvals = board.data?.approvals;
  const asked = new Set(approvals?.proposals.map((p) => p.task_id));
  const rows = (name: Section) => items.filter((t) => sectionOf(t) === name && !(name === 'Needs approval' && asked.has(t.id)))
    .sort((a, b) => (name === 'Scheduled' ? (a.next_run_at ?? '~').localeCompare(b.next_run_at ?? '~') : 0));
  const count = (name: Section) => rows(name).length + (name === 'Needs approval' ? (approvals?.proposals.length ?? 0) + (approvals?.documents.length ?? 0) : 0);
  const present = SECTIONS.filter((name) => count(name) > 0);
  const first = present.flatMap(rows)[0];
  const shown = id ?? (wide ? first?.id : undefined);
  const unread = items.filter((t) => t.unread > 0).length;
  const filters = ['All', ...present, ...(board.data?.team.items.length ? [TEAM] : [])];
  const filter = phone && filters.includes(only) ? only : 'All';
  const showing = (name: string) => filter === 'All' || filter === name;

  const made = (t: Task) => navigate(taskTo(t.id), { replace: !!fresh });
  const list = (
    <div className="ak-col">
      <header className="ak-head">
        <div><h1>Tasks</h1>{!!items.length && <p>{unread ? `${unread} new ${unread === 1 ? 'result' : 'results'}` : 'Work you have given the Agent'}
          {!!unread && <> <button type="button" className="lnk" onClick={() => act.read.mutate(undefined)}>Mark all read</button></>}</p>}</div>
        <div className="ak-acts">
          <Btn onClick={() => navigate(viewTo('activity'))}>Activity</Btn>
          {!!items.length && <Btn pri icon="plus" onClick={() => setSheet({})}>New task</Btn>}
        </div>
      </header>
      {phone && filters.length > 2 && (
        <div className="tsk-filter"><Choose label="Show" value={filter} options={filters.map((value) => ({ value, label: value }))} onChange={(v: string) => setOnly(v)} /></div>
      )}
      {tasks.isPending && <><SkeletonRows rows={3} /><SkeletonRows rows={2} /></>}
      {tasks.isError && !tasks.data && <Trouble error={tasks.error} retry={() => void tasks.refetch()} title="Your tasks did not load" />}
      {tasks.isSuccess && !items.length && <Ready ws={ws} onOwn={() => setSheet({})} onMade={made} />}
      {present.filter(showing).map((name) => (
        <section className="ak-sec" key={name} aria-label={name}>
          <h2>{name}</h2>
          {name === 'Needs approval' && approvals && <Waiting ws={ws} approvals={approvals} />}
          {!!rows(name).length && <ul className="grp list">{rows(name).map((t) => <li key={t.id}><TaskRow t={t} on={t.id === shown} /></li>)}</ul>}
        </section>
      ))}
      {showing(TEAM) && !!board.data?.team.items.length && <Team team={board.data.team} />}
      {board.isError && !board.data && <Trouble error={board.error} retry={() => void board.refetch()} title="Approvals and team tasks did not load" />}
      {filter === 'All' && tasks.isSuccess && <Tell ws={ws} open={query.get('updates') === '1'} />}
    </div>
  );
  const panel = shown && (
    <Panel key={shown} ws={ws} id={shown} base={items.find((t) => t.id === shown)} opened={!!id} wide={wide} listed={tasks.isSuccess}
      proposals={approvals?.proposals.filter((p) => p.task_id === shown) ?? []}
      onEdit={(task) => setSheet({ task })} onDelete={setAsking} />
  );
  return (
    <div className={`hxp agv tasks${wide && (panel || tasks.isPending) ? ' split' : ''}`}>
      {(wide || !id) && list}
      {wide && tasks.isPending && !id && <div className="ak-side"><div className="ak-panel" /></div>}
      {panel && (wide || id) && panel}
      {sheet && <TaskSheet ws={ws} task={sheet.task} start={sheet.start} onClose={closeSheet} onSaved={(t) => { setSheet(null); if (!sheet.task) made(t); }} />}
      {asking && (
        <Confirm title={`Delete “${asking.title}”?`} action="Delete" onClose={() => setAsking(null)}
          text={asking.kind === 'report' ? 'It stops for good, and its past results go with it. The documents it made stay in Documents.'
            : asking.job ? 'It stops for good, and its history goes with it. Its conversation stays in your chats, and documents it made stay in Documents.'
              : 'It stops watching for good, and its past results go with it.'}
          run={async () => { await act.remove.mutateAsync(asking.id); navigate(LIST, { replace: true }); }} />
      )}
    </div>
  );
}

// --- the list ------------------------------------------------------------------------------------

function TaskRow({ t, on }: { t: Task; on: boolean }) {
  const w = t.watch;
  const score = w && w.target !== 'source' ? w.current : null;
  const next = t.state === 'paused' ? 'Paused' : t.state === 'active' && t.next_run_at ? `next ${inSentence(nextShort(t.next_run_at))}` : null;
  const last = lastLine(t);
  const at = t.run?.finished_at ?? t.last_result?.created_at;
  return (
    <Link className="row" to={taskTo(t.id)} aria-current={on || undefined}>
      <span className="lead">{going(t.run) ? <Spin size={16} /> : t.unread > 0 ? <><span className="ak-dot" /><span className="vh">New. </span></>
        : score != null && t.state === 'active' ? <Level score={score} /> : <Sym name={sectionOf(t) === 'Failed' ? 'warning' : taskIcon(t)} size={19} />}</span>
      <span className="rt"><b>{t.title}</b><small>{[t.summary, next].filter(Boolean).join(' · ')}</small>{last && <small className="q">{last}</small>}</span>
      {t.state === 'active' && score != null ? <span className="rs"><b className="num r">{scoreText(score)}</b><small>{levelWord(score)}</small></span>
        : t.state === 'active' && w?.target === 'source' && w.current != null ? <span className="tm">{Math.round(w.current) < 1 ? 'Just updated' : `${hoursText(w.current)} ago`}</span>
          : at && !going(t.run) && <span className="tm">{shortWhen(at)}</span>}
    </Link>
  );
}
const taskIcon = (t: Task): SymbolName => (t.report ? t.report.document : !t.watch ? 'tasks' : t.watch.target === 'source' ? 'source' : t.watch.target === 'route' ? 'route' : 'watch');
/** "Today, 5:00 pm", "Tomorrow", "Mon 28 Dec" */
const nextShort = (iso: string) => (dayGap(new Date(iso)) === 0 ? `Today, ${shortWhen(iso)}` : shortWhen(iso));

/** What waits for this person: proposals from their chats and tasks, and documents to approve. */
function Waiting({ ws, approvals }: { ws: string; approvals: Board['approvals'] }) {
  const qc = useQueryClient();
  return (
    <>
      {approvals.proposals.map((p) => (
        <div className="tsk-ask" key={`${p.message_id}:${p.index}`}>
          <p><span>From “{p.from}”</span><Link className="lnk" to={p.task_id ? taskTo(p.task_id) : `/agent?chat=${p.chat_id}`}>Open</Link></p>
          <ProposalCard c={p.card} message={p.message_id} index={p.index} onMessage={() => void refreshAgent(qc, ws)} />
        </div>
      ))}
      {!!approvals.documents.length && (
        <ul className="grp list">
          {approvals.documents.map((d) => (
            <li key={d.post_id}>
              <Link className="row" to={`/agent?channel=${d.channel_id}`}>
                <span className="lead"><Sym name="approve" size={19} /></span>
                <span className="rt"><b>{d.title}</b><small>{d.from} asks you to approve it in #{d.channel}</small></span>
                <Sym name="right" size={15} pen={2} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const TEAM_SHORT = 6;
/** The app's own mitigation and compliance tasks, overdue first. Each opens its own page. */
function Team({ team }: { team: Board['team'] }) {
  const [all, setAll] = useState(false);
  const rows = all ? team.items : team.items.slice(0, TEAM_SHORT);
  return (
    <section className="ak-sec" aria-label={TEAM}>
      <h2>{TEAM}<span>{team.overdue ? `${team.overdue} overdue of ${team.total}` : `${team.total} open`}</span></h2>
      <ul className="grp list">
        {rows.map((x) => (
          <li key={`${x.kind}:${x.id}`}>
            <Link className="row" to={x.to}>
              <span className="lead"><Sym name={x.overdue ? 'warning' : 'tasks'} size={19} /></span>
              <span className="rt"><b>{x.title}</b><small>{[x.about, x.assignee ?? 'Nobody yet'].filter(Boolean).join(' · ')}</small></span>
              {x.due_date && <span className="tm">{x.overdue ? 'Overdue, ' : 'Due '}{dueDay(x.due_date)}</span>}
            </Link>
          </li>
        ))}
        {team.items.length > TEAM_SHORT && !all && <li><button type="button" className="row more" onClick={() => setAll(true)}>Show {team.items.length - TEAM_SHORT} more</button></li>}
      </ul>
    </section>
  );
}
const dueDay = (iso: string) => new Date(`${iso}T12:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

const LEVEL_ROWS: [keyof Updates, string, number][] = [['critical', 'Critical', 90], ['high', 'High', 70], ['medium', 'Medium', 50], ['low', 'Low', 20]];
const HOW: Choice<Updates['high']>[] = [{ value: 'now', label: 'At once' }, { value: 'daily', label: 'Daily summary' }, { value: 'weekly', label: 'Weekly summary' }, { value: 'never', label: 'Not at all' }];
/** What the Agent starts a conversation about by itself, by level. */
function Tell({ ws, open }: { ws: string; open: boolean }) {
  const u = useUpdates(ws);
  const box = useRef<HTMLElement>(null);
  const ready = !!u.data;
  useEffect(() => {
    if (open && ready) box.current?.scrollIntoView?.({ block: 'center' });
  }, [open, ready]);
  return (
    <section className="ak-sec" aria-label="What I tell you about" ref={box}>
      <h2>What I tell you about</h2>
      {u.isError && !u.data && <Trouble error={u.error} retry={() => void u.refetch()} title="These settings did not load" />}
      {u.data && (
        <ul className="grp list">
          {LEVEL_ROWS.map(([level, name, score]) => (
            <li key={level}>
              <div className="row static">
                <span className="lead"><Level score={score} /></span>
                <span className="rt"><b>{name} risks</b></span>
                <Choose label={`${name} risks`} value={u.data[level]} options={HOW} onChange={(v: Updates['high']) => u.set.mutate({ [level]: v })} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {u.set.isError && <FormError error={u.set.error} />}
    </section>
  );
}

/** Nothing yet: three ready-made tasks, each one click. */
function Ready({ ws, onOwn, onMade }: { ws: string; onOwn: () => void; onMade: (t: Task) => void }) {
  const { create } = useTaskActions(ws);
  const [busy, setBusy] = useState<number | null>(null);
  const start = (i: number) => {
    setBusy(i);
    create.mutate(READY[i].input(), { onSuccess: onMade, onSettled: () => setBusy(null) });
  };
  return (
    <div className="ready">
      <Nothing icon="calendar" title="Let the Agent keep watch" text="It can make a document on a schedule, or tell you when something reaches a limit. Start with one of these." />
      <ul className="grp list">
        {READY.map((r, i) => (
          <li key={r.title}>
            <div className="row static">
              <span className="lead"><Sym name={r.icon} size={20} /></span>
              <span className="rt"><b>{r.title}</b><small>{r.text}</small></span>
              <Btn busy={busy === i} disabled={busy !== null} aria-label={`Add: ${r.title}`} onClick={() => start(i)}>Add</Btn>
            </div>
          </li>
        ))}
      </ul>
      {create.isError && <FormError error={create.error} />}
      <Btn pri icon="plus" onClick={onOwn}>New task</Btn>
    </div>
  );
}

// --- the chosen task -----------------------------------------------------------------------------

function Panel({ ws, id, base, opened, wide, listed, proposals, onEdit, onDelete }: {
  ws: string; id: string; base?: Task; opened: boolean; wide: boolean; listed: boolean; proposals: Board['approvals']['proposals'];
  onEdit: (t: Task) => void; onDelete: (t: Task) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const detail = useTask(ws, id);
  const act = useTaskActions(ws);
  const box = useRef<HTMLDivElement>(null);
  const t: TaskDetail | undefined = detail.data ?? (base && { ...base, results: base.last_result ? [base.last_result] : [] });

  // Opening a task reads its results: they are all on this page.
  const markRead = act.read.mutate;
  const unseen = opened && detail.data ? detail.data.results.filter((r) => !r.read_at).map((r) => r.id).join() : '';
  useEffect(() => {
    if (unseen) markRead(unseen.split(','));
  }, [unseen, markRead]);
  // On a phone this is a page of its own: start at its top.
  useEffect(() => {
    if (!wide) scrollerOf(box.current)?.scrollTo?.(0, 0);
  }, [wide]);

  const back = !wide && <button type="button" className="ak-crumb" onClick={() => navigate(LIST, { replace: true })}><Sym name="back" size={20} pen={2} />Tasks</button>;
  const frame = (children: ReactNode) => <div className="ak-side" ref={box}>{back}<section className="ak-panel" aria-label="Task">{children}</section></div>;
  if (!t) {
    const gone = listed && detail.error instanceof ApiError && detail.error.status === 404;
    return frame(gone ? <Nothing icon="calendar" title="This task is not here any more" text="It may have been deleted."><div className="ak-acts"><Btn onClick={() => navigate(LIST, { replace: true })}>Show all tasks</Btn></div></Nothing>
      : detail.isError ? <Trouble error={detail.error} retry={() => void detail.refetch()} title="This task did not load" />
        : <div className="ak-skel" role="status" aria-label="Loading"><div className="sk-row"><i className="sk-dot" /><span><i style={{ width: '64%' }} /><i style={{ width: '42%' }} /></span></div></div>);
  }
  const running = act.run.isPending || act.work.isPending;
  const run = t.runs?.[0] ?? t.run ?? null;
  const busy = going(run) || (running && !!t.job && t.kind === 'job');
  const failed = run?.state === 'failed';
  const [latest, ...earlier] = t.results;
  const start = (how: 'run' | 'work') => {
    if (!opened) navigate(taskTo(id), { replace: true });
    act[how].mutate(id);
  };
  const setState = (state: 'active' | 'paused') => act.update.mutate({ id, state }, { onError: (e) => toast({ text: errorText(e) }) });
  const error = act.run.error ?? act.work.error ?? act.stop.error;
  return frame(<>
    <header className="thd">
      <h2>{t.title}</h2>
      <p>{[t.summary, t.state === 'paused' ? 'Paused' : t.kind === 'job' && t.state === 'active' && t.next_run_at ? `next ${inSentence(when(t.next_run_at))}` : null].filter(Boolean).join(' · ')}</p>
    </header>
    <div className="ak-acts tacts">
      {going(run) ? <Btn busy={act.stop.isPending} disabled={run!.stopping} onClick={() => act.stop.mutate(id)}>Stop</Btn>
        : t.kind === 'job' ? <Btn icon={failed ? 'refresh' : 'play'} busy={running} onClick={() => start('run')}>{failed ? 'Retry' : 'Run now'}</Btn>
          : <Btn icon={t.kind === 'report' ? 'play' : 'refresh'} busy={act.run.isPending} onClick={() => start('run')}>
            {t.kind === 'watch' ? 'Check now' : latest?.status === 'failed' ? 'Retry' : 'Run now'}</Btn>}
      {t.kind === 'watch' && t.job && !going(run) && <Btn busy={act.work.isPending} onClick={() => start('work')}>{failed ? 'Retry' : 'Do it now'}</Btn>}
      {t.state === 'paused' ? <Btn onClick={() => setState('active')} busy={act.update.isPending}>Resume</Btn>
        : t.state === 'active' && !rightAway(t) && <Btn onClick={() => setState('paused')} busy={act.update.isPending}>Pause</Btn>}
      <Btn onClick={() => onEdit(t)}>Change</Btn>
      {t.chat_id && <Link className="btn ak-btn" to={`/agent?chat=${t.chat_id}`}>Open conversation</Link>}
      <IconBtn name="trash" label="Delete this task" className="end" onClick={() => onDelete(t)} />
    </div>
    {error && !running && !failed && <FormError error={error} />}
    {t.watch && <WatchNow t={t} />}
    {t.job && (
      <div className="tsk-job">
        <h3 className="ish">{t.watch ? 'Then do this' : 'What you asked'}</h3>
        <p>{t.job.instruction}</p>
        {[t.job.research && 'Looks at the web carefully', t.job.only_new && 'Tells you only when there is something new',
          t.job.post_channel && `Posts the result in #${t.job.post_channel}`, t.job.give_tasks && 'May give the team the tasks it suggests']
          .filter(Boolean).map((x) => <p className="tr-note" key={String(x)}>{x}</p>)}
      </div>
    )}
    {t.report && (
      <dl className="tfacts">
        <div><dt>Makes</dt><dd>{KIND_NAME[t.report.document]}</dd></div>
        <div><dt>Next</dt><dd>{t.state === 'paused' ? 'Paused' : t.next_run_at ? when(t.next_run_at) : 'Finished'}</dd></div>
        {t.report.timezone !== timeZone() && <div><dt>Time zone</dt><dd>{clockText(t.report.time)} in {zoneName(t.report.timezone)}</dd></div>}
      </dl>
    )}
    {t.job && (
      <section className="tres" aria-label="Runs" aria-live="polite">
        <h3 className="ish">Latest run</h3>
        {run ? <RunView r={run} />
          : busy ? <div className="tr-now wait"><Spin size={16} /><p>Starting</p></div>
            : <p className="tr-none">It has not run yet.</p>}
        {proposals.map((p) => <ProposalCard key={`${p.message_id}:${p.index}`} c={p.card} message={p.message_id} index={p.index} onMessage={() => void refreshAgent(qc, ws)} />)}
        {(t.runs?.length ?? 0) > 1 && <Runs runs={t.runs!.slice(1)} />}
      </section>
    )}
    {!t.job && (
      <section className="tres" aria-label="Results" aria-live="polite">
        <h3 className="ish">{running || latest ? 'Latest result' : 'Results'}</h3>
        {running ? <div className="tr-now wait"><Spin size={16} /><p>{t.report ? `Making ${theKind(t.report.document)} from today’s data` : 'Checking where it is now'}</p></div>
          : latest ? <Latest r={latest} report={!!t.report} />
            : <p className="tr-none">{t.report ? (t.state === 'active' && t.next_run_at ? `Nothing yet. The first one comes ${inSentence(when(t.next_run_at))}.` : 'Nothing yet. Run it now to see one.') : 'Nothing yet. A result appears here when the limit is reached.'}</p>}
        {!!earlier.length && <Earlier results={earlier} />}
      </section>
    )}
  </>);
}

/** One run: its steps while it works, then the answer in full. */
function RunView({ r }: { r: Run }) {
  const steps = (live: boolean) => !!r.steps.length && (
    <ol className="tsk-steps">{r.steps.map((x, i) => <li key={i}>{live && i === r.steps.length - 1 ? <Spin size={14} /> : <Sym name="check" size={14} pen={2} />}<span>{x}</span></li>)}</ol>
  );
  return (
    <div className="tr-now">
      {going(r) ? (
        <>
          <p className="tr-head">{r.state === 'waiting' ? 'Waiting to start' : r.stopping ? 'Stopping after this step' : 'Working on it'}</p>
          {steps(true)}
          <p className="tr-note">You can leave this page. It goes on.</p>
        </>
      ) : r.state === 'failed' ? (
        <>
          <p className="tr-head"><Sym name="warning" size={18} />{r.error ?? 'It did not finish'}</p>
          {steps(false)}
        </>
      ) : r.state === 'stopped' ? (
        <>
          <p className="tr-head">You stopped it</p>
          {steps(false)}
        </>
      ) : (
        <>
          {r.answer ? <div className="tsk-answer"><Said text={r.answer} /></div> : <p className="tr-head">Done</p>}
          {r.outcome && <p className="tr-note">{r.outcome}</p>}
          {r.document_id && <Link className="btn ak-btn" to={documentTo(r.document_id)}>Open document</Link>}
        </>
      )}
      <p className="tr-note">{when(r.finished_at ?? r.started_at ?? r.created_at)}</p>
    </div>
  );
}

const RUN_WORD: Record<Run['state'], string> = { waiting: 'Waiting to start', running: 'Running', approval: 'Waiting for approval', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
/** Earlier runs; each opens in place. */
function Runs({ runs }: { runs: Run[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const rows = all ? runs : runs.slice(0, SHORT);
  return (
    <>
      <h3 className="ish">Earlier</h3>
      <ul className="tr-old">
        {rows.map((r) => (
          <li key={r.id}>
            <button type="button" className="tsk-run" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
              <span className="tr-tx"><b>{when(r.created_at)}</b><small>{r.error ?? (r.answer?.replaceAll('**', '') || RUN_WORD[r.state])}</small></span>
              <Sym name="right" size={15} pen={2} />
            </button>
            {open === r.id && <RunView r={r} />}
          </li>
        ))}
        {runs.length > SHORT && !all && <li><button type="button" onClick={() => setAll(true)}>Show all {runs.length}</button></li>}
      </ul>
    </>
  );
}

/** A watch: the value against its limit, and in words. */
function WatchNow({ t }: { t: Task }) {
  const w = t.watch!;
  const hours = w.target === 'source';
  const limit = (hours ? w.stale_hours : w.threshold) ?? (hours ? 24 : 60);
  const name = w.target === 'any_risk' ? 'The highest risk' : (w.target_name ?? t.title);
  const now = w.current ?? null;
  return (
    <div className="watchnow">
      <p className="wn-name">{name}</p>
      <LimitScale value={now} limit={limit} hours={hours} name={name} />
      <p className="wn-say">
        {now == null ? 'No value yet.'
          // A source's last update and the limit are all that is known: not whether it will update again.
          : hours ? `It last updated ${now < 1 ? 'within the hour' : `${hoursText(now)} ago`}. Your limit is ${hoursText(limit)}.`
            : w.above ? <><Level score={now} size={16} /><span>{levelWord(now)}, over your limit of {limit}.</span></>
              : `${Math.max(1, Math.round(limit - now))} below your limit.`}
      </p>
      <p className="wn-when">{t.state === 'paused' ? 'Paused, so it is not being checked.' : `${w.checked_at ? `Checked ${inSentence(when(w.checked_at))}. ` : ''}It is checked every time your data updates.`}</p>
    </div>
  );
}

/** Where a result leads: the document it made, or the risk it is about. */
const resultTo = (r: Result) => (r.document_id ? `${documentTo(r.document_id)}${r.document_version ? `&v=${r.document_version}` : ''}` : r.risk_id ? `/risks/${r.risk_id}` : null);

function Latest({ r, report }: { r: Result; report: boolean }) {
  const to = resultTo(r);
  return (
    <div className="tr-now">
      <p className="tr-head">{r.status === 'failed' && <Sym name="warning" size={18} />}{r.headline}</p>
      {r.detail && <p className="tr-note">{r.detail}</p>}
      <p className="tr-note">{when(r.created_at)}</p>
      {to && <Link className="btn ak-btn" to={to}>{r.document_id ? 'Open document' : 'Open risk'}</Link>}
      {!to && report && r.status === 'done' && <p className="tr-note">The document was deleted.</p>}
    </div>
  );
}

function Earlier({ results }: { results: Result[] }) {
  const [all, setAll] = useState(false);
  const rows = all ? results : results.slice(0, SHORT);
  return (
    <>
      <h3 className="ish">Earlier</h3>
      <ul className="tr-old">
        {rows.map((r) => {
          const to = resultTo(r);
          const text = <><span className="tr-tx"><b>{when(r.created_at)}</b><small>{r.headline}</small></span>{to && <Sym name="right" size={15} pen={2} />}</>;
          return <li key={r.id}>{to ? <Link to={to} aria-label={`${when(r.created_at)}. ${r.headline} ${r.document_id ? 'Open the document' : 'Open the risk'}`}>{text}</Link> : <div>{text}</div>}</li>;
        })}
        {results.length > SHORT && !all && <li><button type="button" onClick={() => setAll(true)}>Show all {results.length}</button></li>}
      </ul>
    </>
  );
}
