// Tasks: what the Agent does without being asked again. New results first, then the scheduled
// reports, the watches, and what is paused; the chosen one beside the list with its last result
// and every action. On a phone the chosen one is its own page.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSession } from '../../../app/Session';
import { useToast } from '../../../app/Toast';
import { ApiError, errorText } from '../../../api/errors';
import { documentTo, KIND_NAME, taskTo } from '../../../assistant/agent-cards';
import { scoreText } from '../../../lib/format';
import { Link, navigate, useLocation } from '../../../lib/router';
import { timeZone, useTask, useTaskActions, useTasks, type Result, type Task, type TaskDetail, type TaskInput } from '../api';
import { Btn, Confirm, FormError, IconBtn, Level, LimitScale, Nothing, SkeletonRows, Spin, Sym, Trouble, scrollerOf, useWide, type SymbolName } from './kit';
import { TaskSheet } from './TaskSheet';
import { clockText, dayGap, hoursText, inSentence, levelWord, shortWhen, theKind, when, zoneName } from './words';
import './tasks.css';

const LIST = '/agent?view=tasks';
/** Three to start with; one click makes each. */
const READY: { icon: SymbolName; title: string; text: string; input: () => TaskInput }[] = [
  { icon: 'executive_brief', title: 'A brief every Monday', text: 'An executive brief at 9:00 am, ready when the week starts',
    input: () => ({ title: 'Monday executive brief', report: { document: 'executive_brief', cadence: 'weekly', weekday: 0, time: '09:00', timezone: timeZone() } }) },
  { icon: 'watch', title: 'Tell me when a risk turns high', text: 'A new result as soon as any risk reaches 60',
    input: () => ({ title: 'Any risk at 60', watch: { target: 'any_risk', threshold: 60 } }) },
  { icon: 'board_deck', title: 'Board slides every month', text: 'A board deck on the 1st at 8:00 am',
    input: () => ({ title: 'Monthly board deck', report: { document: 'board_deck', cadence: 'monthly', month_day: 1, time: '08:00', timezone: timeZone() } }) },
];

export function TasksView() {
  const { workspace } = useSession();
  const ws = workspace.id;
  const id = useLocation().query.get('id');
  const wide = useWide();
  const tasks = useTasks(ws);
  const act = useTaskActions(ws);
  const [sheet, setSheet] = useState<{ task?: Task } | null>(null);
  const [asking, setAsking] = useState<Task | null>(null);
  // A result stays under "New results" until you leave, so the list does not move while you read.
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [fromNew, setFromNew] = useState(false);

  const items = tasks.data?.items ?? [];
  const isNew = (t: Task) => !!t.last_result && (t.unread > 0 || kept.has(t.id));
  const news = items.filter(isNew).sort((a, b) => b.last_result!.created_at.localeCompare(a.last_result!.created_at));
  const on = items.filter((t) => t.state === 'active');
  const groups: [string, Task[]][] = [
    ['Scheduled reports', on.filter((t) => t.kind === 'report').sort((a, b) => (a.next_run_at ?? '~').localeCompare(b.next_run_at ?? '~'))],
    ['Watches', on.filter((t) => t.kind === 'watch')],
    ['Paused', items.filter((t) => t.state === 'paused')],
    ['Finished', items.filter((t) => t.state === 'done')],
  ];
  const first = news[0] ?? groups.flatMap(([, list]) => list)[0];
  const shown = id ?? (wide ? first?.id : undefined);
  const newHere = !!shown && (id ? fromNew : true) && news.some((t) => t.id === shown);
  const unread = items.filter((t) => t.unread > 0).length;

  const made = (t: Task) => { setFromNew(false); navigate(taskTo(t.id)); };
  const list = (
    <div className="ak-col">
      <header className="ak-head">
        <div><h1>Tasks</h1>{!!items.length && <p>{unread ? `${unread} new ${unread === 1 ? 'result' : 'results'}` : 'Reports on a schedule, and limits to watch'}</p>}</div>
        {!!items.length && <Btn pri icon="plus" onClick={() => setSheet({})}>New task</Btn>}
      </header>
      {tasks.isPending && <><SkeletonRows rows={3} /><SkeletonRows rows={2} /></>}
      {tasks.isError && !tasks.data && <Trouble error={tasks.error} retry={() => void tasks.refetch()} title="Your tasks did not load" />}
      {tasks.isSuccess && !items.length && <Ready ws={ws} onOwn={() => setSheet({})} onMade={made} />}
      {!!news.length && (
        <section className="ak-sec" aria-label="New results">
          <h2>New results{unread > 1 && <button type="button" className="lnk" onClick={() => { setKept(new Set(news.map((t) => t.id))); act.read.mutate(undefined); }}>Mark all read</button>}</h2>
          <ul className="grp list">{news.map((t) => <li key={t.id}><NewRow t={t} on={newHere && t.id === shown} onOpen={() => setFromNew(true)} /></li>)}</ul>
        </section>
      )}
      {groups.map(([name, rows]) => !!rows.length && (
        <section className="ak-sec" key={name} aria-label={name}>
          <h2>{name}</h2>
          <ul className="grp list">{rows.map((t) => <li key={t.id}><TaskRow t={t} on={!newHere && t.id === shown} onOpen={() => setFromNew(false)} /></li>)}</ul>
        </section>
      ))}
    </div>
  );
  const panel = shown && (
    <Panel key={shown} ws={ws} id={shown} base={items.find((t) => t.id === shown)} opened={!!id} wide={wide} listed={tasks.isSuccess}
      onSeen={() => setKept((k) => new Set(k).add(shown))} onEdit={(task) => setSheet({ task })} onDelete={setAsking} />
  );
  return (
    <div className={`hxp agv tasks${wide && (panel || tasks.isPending) ? ' split' : ''}`}>
      {(wide || !id) && list}
      {wide && tasks.isPending && !id && <div className="ak-side"><div className="ak-panel" /></div>}
      {panel && (wide || id) && panel}
      {sheet && <TaskSheet ws={ws} task={sheet.task} onClose={() => setSheet(null)} onSaved={(t) => { setSheet(null); if (!sheet.task) made(t); }} />}
      {asking && (
        <Confirm title={`Delete “${asking.title}”?`} action="Delete" onClose={() => setAsking(null)}
          text={asking.kind === 'report' ? 'It stops for good, and its past results go with it. The documents it made stay in Documents.' : 'It stops watching for good, and its past results go with it.'}
          run={async () => { await act.remove.mutateAsync(asking.id); navigate(LIST, { replace: true }); }} />
      )}
    </div>
  );
}

// --- the list ------------------------------------------------------------------------------------

function NewRow({ t, on, onOpen }: { t: Task; on: boolean; onOpen: () => void }) {
  const r = t.last_result!;
  return (
    <Link className="row" to={taskTo(t.id)} aria-current={on || undefined} onClick={onOpen}>
      <span className="lead">{t.unread > 0 && <><span className="ak-dot" /><span className="vh">New. </span></>}</span>
      <span className="rt"><b>{t.title}</b><small>{r.headline}</small></span>
      <span className="tm">{t.unread > 1 && <span className="many">{t.unread} new</span>}{shortWhen(r.created_at)}</span>
    </Link>
  );
}

function TaskRow({ t, on, onOpen }: { t: Task; on: boolean; onOpen: () => void }) {
  const w = t.watch;
  const score = w && w.target !== 'source' ? w.current : null;
  return (
    <Link className="row" to={taskTo(t.id)} aria-current={on || undefined} onClick={onOpen}>
      <span className="lead">{score != null && t.state === 'active' ? <Level score={score} /> : <Sym name={taskIcon(t)} size={19} />}</span>
      <span className="rt"><b>{t.title}</b><small>{t.summary}</small></span>
      {t.state === 'active' && t.next_run_at && <span className="tm">{nextShort(t.next_run_at)}</span>}
      {t.state === 'active' && score != null && <span className="rs"><b className="num r">{scoreText(score)}</b><small>{levelWord(score)}</small></span>}
      {t.state === 'active' && w?.target === 'source' && w.current != null && <span className="tm">{Math.round(w.current) < 1 ? 'Just updated' : `${hoursText(w.current)} ago`}</span>}
    </Link>
  );
}
const taskIcon = (t: Task): SymbolName => (t.report ? t.report.document : t.watch?.target === 'source' ? 'source' : t.watch?.target === 'route' ? 'route' : 'watch');
/** "Today, 5:00 pm", "Tomorrow", "Mon 28 Dec" */
const nextShort = (iso: string) => (dayGap(new Date(iso)) === 0 ? `Today, ${shortWhen(iso)}` : shortWhen(iso));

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

function Panel({ ws, id, base, opened, wide, listed, onSeen, onEdit, onDelete }: {
  ws: string; id: string; base?: Task; opened: boolean; wide: boolean; listed: boolean; onSeen: () => void; onEdit: (t: Task) => void; onDelete: (t: Task) => void;
}) {
  const toast = useToast();
  const detail = useTask(ws, id);
  const act = useTaskActions(ws);
  const box = useRef<HTMLDivElement>(null);
  const t: TaskDetail | undefined = detail.data ?? (base && { ...base, results: base.last_result ? [base.last_result] : [] });

  // Opening a task reads its results: they are all on this page.
  const seen = useRef(onSeen);
  const markRead = act.read.mutate;
  const fresh = opened && detail.data ? detail.data.results.filter((r) => !r.read_at).map((r) => r.id).join() : '';
  useEffect(() => {
    if (!fresh) return;
    seen.current();
    markRead(fresh.split(','));
  }, [fresh, markRead]);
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
  const running = act.run.isPending;
  const [latest, ...earlier] = t.results;
  const run = () => {
    if (!opened) navigate(taskTo(id), { replace: true });
    act.run.mutate(id);
  };
  const setState = (state: 'active' | 'paused') => act.update.mutate({ id, state }, { onError: (e) => toast({ text: errorText(e) }) });
  return frame(<>
    <header className="thd">
      <h2>{t.title}</h2>
      <p>{t.summary}</p>
    </header>
    <div className="ak-acts tacts">
      <Btn icon={t.kind === 'report' ? 'play' : 'refresh'} busy={running} onClick={run}>{t.kind === 'report' ? 'Run now' : 'Check now'}</Btn>
      {t.state === 'paused' ? <Btn onClick={() => setState('active')} busy={act.update.isPending}>Resume</Btn>
        : t.state === 'active' && <Btn onClick={() => setState('paused')} busy={act.update.isPending}>Pause</Btn>}
      <Btn onClick={() => onEdit(t)}>Edit</Btn>
      <IconBtn name="trash" label="Delete this task" className="end" onClick={() => onDelete(t)} />
    </div>
    {act.run.isError && !running && <FormError error={act.run.error} />}
    {t.watch && <WatchNow t={t} />}
    {t.report && (
      <dl className="tfacts">
        <div><dt>Makes</dt><dd>{KIND_NAME[t.report.document]}</dd></div>
        <div><dt>Next</dt><dd>{t.state === 'paused' ? 'Paused' : t.next_run_at ? when(t.next_run_at) : 'Finished'}</dd></div>
        {t.report.timezone !== timeZone() && <div><dt>Time zone</dt><dd>{clockText(t.report.time)} in {zoneName(t.report.timezone)}</dd></div>}
      </dl>
    )}
    <section className="tres" aria-label="Results" aria-live="polite">
      <h3 className="ish">{running || latest ? 'Latest result' : 'Results'}</h3>
      {running ? <div className="tr-now wait"><Spin size={16} /><p>{t.report ? `Making ${theKind(t.report.document)} from today’s data` : 'Checking where it is now'}</p></div>
        : latest ? <Latest r={latest} report={!!t.report} />
          : <p className="tr-none">{t.report ? (t.state === 'active' && t.next_run_at ? `Nothing yet. The first one comes ${inSentence(when(t.next_run_at))}.` : 'Nothing yet. Run it now to see one.') : 'Nothing yet. A result appears here when the limit is reached.'}</p>}
      {!!earlier.length && <Earlier results={earlier} />}
    </section>
  </>);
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

const SHORT = 4;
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
