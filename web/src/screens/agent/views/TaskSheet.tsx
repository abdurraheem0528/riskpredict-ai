// New task, or a change to one. A task for the Agent is one line in your own words, then when, then
// a few options that already have a sensible answer: write it and press Start. A scheduled document
// and a watched limit are sentences you complete: "Make an executive brief every week on Monday at
// 9:00 am." The last line says it back in full, with when it runs next or where the value is now.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useEntities, useRisks, useSources } from '../../../api/queries';
import { KIND_NAME } from '../../../assistant/agent-cards';
import { getChat } from '../../../assistant/api';
import { placePhrase, scoreText } from '../../../lib/format';
import { timeZone, useBoard, useChannels, useDocument, useTaskActions, type DocKind, type Job, type Report, type Task, type TaskInput, type Watch } from '../api';
import { Btn, ChooseDay, Choose, Field, Finder, FormError, Level, LimitScale, Seg, Sheet, Switch, Sym, type Choice, type Found } from './kit';
import { ABOUT, SCHEDULED, WEEKDAYS, aKind, clockText, dayText, hoursText, isoDay, limitText, localDay, nextRun, ordinal, scheduleText, watchText } from './words';

type Cadence = Report['cadence'];
const CADENCES: Choice<Cadence>[] = [
  { value: 'once', label: 'once' }, { value: 'daily', label: 'every day' }, { value: 'weekdays', label: 'every weekday' },
  { value: 'weekly', label: 'every week' }, { value: 'monthly', label: 'every month' },
];
type When = 'now' | Cadence | 'limit';
const WHENS: Choice<When>[] = [{ value: 'now', label: 'right now' }, ...CADENCES, { value: 'limit', label: 'when a limit is crossed' }];
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
const MONTH_DAYS: Choice<number>[] = Array.from({ length: 31 }, (_, i) => ({ value: i + 1, label: i === 30 ? 'the last day' : `the ${ordinal(i + 1)}` }));
const HOURS = [6, 12, 24, 48, 72, 168];
const LIMITS = [40, 50, 60, 70, 80, 90];
const withOwn = (list: number[], own: number) => (list.includes(own) ? list : [...list, own].sort((a, b) => a - b));
const INSTRUCTION = 1000;

/** What is watched, with its value now when it is known. */
type Target = { target: Watch['target']; id: string | null; name: string; now: number | null };
const ANY: Target = { target: 'any_risk', id: null, name: 'any risk', now: null };

/** What a new sheet starts from: words from a link, a chat to repeat, or a document to add versions to. */
export type Start = { kind?: 'job' | 'report' | 'watch'; text?: string; chat?: string; document?: string };

type Times = Pick<Report, 'time' | 'weekday' | 'month_day' | 'date'>;

export function TaskSheet({ ws, task, start, onClose, onSaved }: { ws: string; task?: Task; start?: Start; onClose: () => void; onSaved: (t: Task) => void }) {
  const act = useTaskActions(ws);
  const job = task?.job ?? null;
  const [kind, setKind] = useState<'job' | 'report' | 'watch'>(task?.kind ?? start?.kind ?? (start?.document ? 'report' : 'job'));
  const [title, setTitle] = useState(task?.title ?? '');
  const [text, setText] = useState(job?.instruction ?? start?.text ?? '');
  const [when, setWhen] = useState<When>(task?.kind === 'job' ? (job?.cadence ?? 'now') : 'now');
  const [times, setTimes] = useState<Times>(() => ({ time: job?.time ?? '08:00', weekday: job?.weekday ?? 0, month_day: job?.month_day ?? 1, date: job?.date ?? null }));
  const [report, setReport] = useState<Report>(() => task?.report ?? { document: 'executive_brief', cadence: 'weekly', time: '09:00', timezone: timeZone(), weekday: 0, month_day: 1, date: null });
  const [target, setTarget] = useState<Target>(() => (task?.watch ? { target: task.watch.target, id: task.watch.target_id ?? null, name: task.watch.target === 'any_risk' ? ANY.name : (task.watch.target_name ?? task.title), now: task.watch.current ?? null } : ANY));
  const [limit, setLimit] = useState(task?.watch?.threshold ?? 60);
  const [hours, setHours] = useState(task?.watch?.stale_hours ?? 24);
  const [research, setResearch] = useState(job?.research ?? false);
  const [onlyNew, setOnlyNew] = useState(job?.only_new ?? false);
  const [channel, setChannel] = useState(job?.post_channel_id ?? '');
  const [giveTasks, setGiveTasks] = useState(job?.give_tasks ?? false);
  const watching = kind === 'watch' || (kind === 'job' && when === 'limit');
  const found = useTargets(ws, watching);

  // "Repeat this" from a chat: its first question is the line to start from.
  const chat = useQuery({ queryKey: [ws, 'agent', 'repeat', start?.chat], enabled: !!start?.chat, queryFn: () => getChat(ws, start!.chat!) });
  const first = chat.data?.messages.find((m) => m.role === 'user')?.text;
  const filled = useRef(false);
  useEffect(() => {
    if (!first || filled.current) return;
    filled.current = true;
    setText((t) => t || first.slice(0, INSTRUCTION));
  }, [first]);
  const of = useDocument(ws, start?.document ?? null).data;

  const tomorrow = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 1);
  const set = (r: Partial<Report>) => setReport((x) => ({ ...x, ...r }));
  // Only what the choice uses is sent, and always on this device's clock.
  const only = (cadence: Cadence, t: Times) => ({
    cadence, time: t.time, timezone: timeZone(),
    ...(cadence === 'weekly' ? { weekday: t.weekday ?? 0 } : {}), ...(cadence === 'monthly' ? { month_day: t.month_day ?? 1 } : {}),
    ...(cadence === 'once' ? { date: isoDay(t.date ? localDay(t.date) : tomorrow) } : {}),
  });
  const docKind: DocKind = of?.kind ?? report.document;
  const schedule: Report = { document: docKind, ...only(report.cadence, report) };
  const timed = when !== 'now' && when !== 'limit' ? only(when, times) : null;
  const next = kind === 'report' ? nextRun(schedule) : timed ? nextRun(timed) : null;
  const passed = (kind === 'report' && !next) || (kind === 'job' && !!timed && !next);

  const now = target.target === 'any_risk' ? (found.highest ?? target.now) : target.now;
  const source = target.target === 'source';
  const watch: Watch = { target: target.target, ...(target.id ? { target_id: target.id } : {}), ...(source ? { stale_hours: hours } : { threshold: limit }) };
  const at = now == null ? '' : source ? ` It last updated ${now < 1 ? 'within the hour' : `${hoursText(now)} ago`}.`
    : now >= limit ? ` ${target.target === 'any_risk' ? 'The highest is' : 'It is'} already at ${scoreText(now)}.` : ` ${target.target === 'any_risk' ? 'The highest is' : 'It is'} at ${scoreText(now)} now.`;
  const whenText = watchText({ target: target.target, threshold: limit, stale_hours: hours }, target.name);

  // A watch may carry a "then do this" line of its own.
  const thenDo = kind === 'watch' && !!task;
  const work: Job | null = text.trim() && (kind === 'job' || thenDo) ? {
    instruction: text.trim(), research, only_new: onlyNew, post_channel_id: channel || null, give_tasks: giveTasks,
    ...(kind === 'job' && timed ? timed : { timezone: timeZone() }),
  } : null;

  const says = kind === 'watch' ? `${whenText}, ${text.trim() ? 'I do what you wrote' : 'tell me'}.${at}`
    : passed ? 'That time has passed. Choose a later one.'
      : kind === 'report' ? `${scheduleText(schedule)}, make ${aKind(schedule.document)}.${schedule.cadence === 'once' ? '' : ` Next: ${dayText(next!)}.`}`
        : when === 'now' ? (task ? 'It runs when you press Run now.' : 'Starts right away. It goes on if you leave.')
          : when === 'limit' ? `${whenText}, I do this.${at}`
            : `${scheduleText(timed!)}.${when === 'once' ? '' : ` Next: ${dayText(next!)}.`}`;

  const sameTimes = (a: Job, b: Job) => (a.cadence ?? null) === (b.cadence ?? null)
    && (!a.cadence || (a.time === b.time && (a.weekday ?? null) === (b.weekday ?? null) && (a.month_day ?? null) === (b.month_day ?? null) && (a.date ?? null) === (b.date ?? null)));
  const sameWork = (a: Job | null, b: Job | null) => (!a || !b ? a === b : a.instruction === b.instruction && !!a.research === !!b.research
    && !!a.only_new === !!b.only_new && (a.post_channel_id ?? null) === (b.post_channel_id ?? null) && !!a.give_tasks === !!b.give_tasks && sameTimes(a, b));
  const sameWatch = () => task!.watch!.target === watch.target && (task!.watch!.target_id ?? null) === (watch.target_id ?? null) && (source ? task!.watch!.stale_hours === hours : task!.watch!.threshold === limit);

  const save = () => {
    const name = title.trim();
    const done = { onSuccess: onSaved };
    const named = name ? { title: name } : {};
    if (!task) {
      const input: TaskInput = kind === 'job' ? { ...named, job: work!, ...(when === 'limit' ? { watch } : {}) }
        : kind === 'report' ? { ...named, report: { ...schedule, ...(start?.document ? { document_id: start.document } : {}) } } : { ...named, watch };
      return act.create.mutate(input, done);
    }
    const sameName = !name || name === task.title;
    const same = task.kind === 'report' ? scheduleText(schedule) === scheduleText(task.report!) && schedule.document === task.report!.document && (task.report!.timezone === schedule.timezone || report === task.report)
      : (task.kind === 'job' || sameWatch()) && sameWork(work, job);
    if (same && sameName) return onClose();
    act.update.mutate({
      id: task.id, ...(sameName ? {} : { title: name }),
      ...(same ? {} : task.kind === 'report' ? { report: schedule } : task.kind === 'job' ? { job: work! } : { ...(sameWatch() ? {} : { watch }), ...(sameWork(work, job) ? {} : { job: work }) }),
    }, done);
  };
  const busy = act.create.isPending || act.update.isPending;
  const error = act.create.error ?? act.update.error;
  const ready = kind === 'job' ? !!text.trim() && !passed : !passed;

  const finder = (
    <>
      <Finder inline label="What to watch" placeholder="Search suppliers, risks, routes" text={target.name} picked={target.target === 'any_risk' ? 'any' : target.id}
        groups={found.groups} busy={found.busy} failed={found.failed} none="Nothing to watch yet. Connect or upload a supplier list first." onPick={(r) => setTarget(found.of(r.id))} />{' '}
      {source ? <><span>has not updated for </span><Choose inline label="Limit" value={hours} options={withOwn(HOURS, hours).map((value) => ({ value, label: hoursText(value) }))} onChange={(n: number) => setHours(n)} /></>
        : <><span>reaches </span><Choose inline label="Limit" value={limit} text={limitText(limit)} onChange={(n: number) => setLimit(n)}
          options={withOwn(LIMITS, limit).map((value) => ({ value, label: limitText(value), lead: <Level score={value} size={18} /> }))} /></>}
    </>
  );
  const scale = <LimitScale value={now} limit={source ? hours : limit} hours={source} name={target.target === 'any_risk' ? 'The highest risk' : target.name} onLimit={source ? undefined : setLimit} />;
  const clock = (cadence: Cadence, t: Times, put: (v: Partial<Times>) => void) => {
    const day = t.date ? localDay(t.date) : tomorrow;
    return (
      <>
        {cadence === 'weekly' && <><span>on </span><Choose inline label="Day" value={t.weekday ?? 0} options={WEEKDAYS.map((label, value) => ({ value, label }))} onChange={(weekday: number) => put({ weekday })} />{' '}</>}
        {cadence === 'monthly' && <><span>on </span><Choose inline label="Day of the month" value={t.month_day ?? 1} options={MONTH_DAYS} onChange={(month_day: number) => put({ month_day })} />{' '}</>}
        {cadence === 'once' && <><span>on </span><ChooseDay inline label="Date" value={day} min={new Date()} text={dayText(day)} onChange={(d) => put({ date: isoDay(d) })} />{' '}</>}
        <span>at </span>
        <Choose inline label="Time" value={t.time} options={(TIMES.includes(t.time) ? TIMES : [...TIMES, t.time].sort()).map((value) => ({ value, label: clockText(value) }))} onChange={(time: string) => put({ time })} />
      </>
    );
  };

  return (
    <Sheet title={task ? 'Edit task' : 'New task'} onClose={onClose} busy={busy}
      foot={<>
        <p className="say" role="status">{says}</p>
        <Btn onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn pri busy={busy} disabled={!ready} onClick={save}>{task ? 'Save' : kind === 'job' ? 'Start' : 'Create task'}</Btn>
      </>}>
      {!task && !start?.document && <Seg label="Kind of task" value={kind} onChange={setKind} options={[{ value: 'job', label: 'Do something' }, { value: 'report', label: 'Make a document' }, { value: 'watch', label: 'Watch a limit' }]} />}
      {kind === 'job' && (
        <>
          <Instruction ws={ws} label="What should I do?" value={text} onChange={setText} examples={!task} />
          <div>
            <p className="say-it">
              <span>Do it </span>
              {task && task.kind === 'job' ? <Choose inline label="When" value={when} options={WHENS.filter((w) => w.value !== 'limit')} onChange={(w: When) => setWhen(w)} />
                : <Choose inline label="When" value={when} options={WHENS} onChange={(w: When) => setWhen(w)} />}{' '}
              {timed && clock(timed.cadence, times, (v) => setTimes((x) => ({ ...x, ...v })))}
              {when === 'limit' && <><br />{finder}</>}
            </p>
            {when === 'limit' && scale}
          </div>
        </>
      )}
      {kind === 'report' && (
        <div>
          <p className="say-it">
            {start?.document ? <span>Add a new version of {of?.title ?? 'the document'} </span> : (
              <>
                <span>Make </span>
                <Choose inline first label="Document" value={report.document} text={aKind(report.document)} onChange={(document: DocKind) => set({ document })}
                  options={SCHEDULED.map((k) => ({ value: k, label: KIND_NAME[k], lead: <Sym name={k} size={18} /> }))} />{' '}
              </>
            )}
            <Choose inline label="How often" value={report.cadence} options={CADENCES} onChange={(cadence: Cadence) => set({ cadence })} />{' '}
            {clock(report.cadence, report, set)}
          </p>
          <p className="about">{ABOUT[docKind]}.</p>
        </div>
      )}
      {kind === 'watch' && (
        <div>
          <p className="say-it"><span>Tell me when </span>{finder}</p>
          {scale}
        </div>
      )}
      {thenDo && <Instruction ws={ws} label="Then do this (optional)" value={text} onChange={setText} />}
      {(kind === 'job' || (thenDo && !!text.trim())) && (
        <Options ws={ws} repeats={kind === 'watch' || (when !== 'now' && when !== 'once')}
          research={research} setResearch={setResearch} onlyNew={onlyNew} setOnlyNew={setOnlyNew}
          channel={channel} setChannel={setChannel} giveTasks={giveTasks} setGiveTasks={setGiveTasks} />
      )}
      <Field label="Name">{(p) => <input {...p} className="ak-input" type="text" maxLength={120} value={title} placeholder={task?.title ?? 'Named for you if you leave this empty'} autoComplete="off" onChange={(e) => setTitle(e.target.value)} />}</Field>
      {error && !busy && <FormError error={error} />}
    </Sheet>
  );
}

/** The work in the person's own words, with four to start from. */
function Instruction({ ws, label, value, onChange, examples }: { ws: string; label: string; value: string; onChange: (v: string) => void; examples?: boolean }) {
  const suppliers = useEntities(ws, '', !!examples, 'supplier');
  // A supplier of theirs, the one with the highest score: never a name they do not have.
  const top = [...(suppliers.data?.items ?? [])].sort((a, b) => (b.max_score ?? 0) - (a.max_score ?? 0))[0]?.name;
  const four = [
    'Check my suppliers against sanctions lists and tell me what you find',
    top ? `Look into ${top} and prepare a report` : 'Look into my riskiest supplier and prepare a report',
    'Compare today’s exposure with last week’s',
    'Follow up the overdue mitigation tasks and tell me who to chase',
  ];
  return (
    <div className="tsk-what">
      <Field label={label}>{(p) => <textarea {...p} {...(examples ? { 'data-first': true } : {})} className="ak-input big" rows={3} maxLength={INSTRUCTION} value={value} onChange={(e) => onChange(e.target.value)} />}</Field>
      {examples && (
        <ul className="tsk-eg" aria-label="Examples">
          {four.map((x) => <li key={x}><button type="button" onClick={() => onChange(x)}>{x}</button></li>)}
        </ul>
      )}
    </div>
  );
}

/** The options of a job. Each has an answer already. */
function Options({ ws, repeats, research, setResearch, onlyNew, setOnlyNew, channel, setChannel, giveTasks, setGiveTasks }: {
  ws: string; repeats: boolean; research: boolean; setResearch: (v: boolean) => void; onlyNew: boolean; setOnlyNew: (v: boolean) => void;
  channel: string; setChannel: (v: string) => void; giveTasks: boolean; setGiveTasks: (v: boolean) => void;
}) {
  const channels = useChannels(ws).data?.items ?? [];
  const mode = useBoard(ws).data?.mode;
  const row = (label: string, on: boolean, set: (v: boolean) => void) => (
    <li><span>{label}</span><Switch on={on} onChange={set} label={label} /></li>
  );
  return (
    <div className="tsk-opts">
      <ul>
        {row('Look at the web carefully', research, setResearch)}
        {repeats && row('Only tell me when there is something new', onlyNew, setOnlyNew)}
        {!!channels.length && (
          <li>
            <span>Post the result in</span>
            <Choose label="Post the result in" value={channel} onChange={(v: string) => setChannel(v)}
              options={[{ value: '', label: 'No channel' }, ...channels.map((c) => ({ value: c.id, label: `#${c.name}` }))]} />
          </li>
        )}
        {row('Give the team the tasks it suggests', giveTasks, setGiveTasks)}
      </ul>
      {(giveTasks || !!channel) && mode && (
        <p className="about">{mode === 'auto' ? 'By choosing this you allow it beforehand: it happens without asking you again.'
          : mode === 'assist' ? 'The Agent is on Assist, so this waits for your approval. On Auto it happens by itself.'
            : 'The Agent is on Ask, so it only looks and tells you. Nothing is posted or given to the team.'}</p>
      )}
    </div>
  );
}

/** Everything that can be watched, in groups, with each one's score now. */
function useTargets(ws: string, on: boolean) {
  const risks = useRisks(ws, { group: 'story', limit: 50 });
  const suppliers = useEntities(ws, '', on, 'supplier');
  const routes = useEntities(ws, '', on, 'route');
  const sources = useSources(ws);
  const all = useMemo(() => {
    const stories = risks.data?.pages.flatMap((p) => p.items) ?? [];
    const hoursSince = (iso: string | null) => (iso ? Math.max(0, (Date.now() - new Date(iso).getTime()) / 3_600_000) : null);
    const list: { group: string; t: Target; note?: string }[] = [
      ...stories.map((r) => ({ group: 'Risks', note: r.entity.name, t: { target: 'risk' as const, id: r.id, name: placePhrase(r.category, r.where, { city: r.entity.city, leadType: r.lead?.type, fallback: r.title }), now: r.score } })),
      ...(suppliers.data?.items ?? []).map((e) => ({ group: 'Suppliers', note: e.place ?? e.city ?? undefined, t: { target: 'supplier' as const, id: e.id, name: e.name, now: e.max_score } })),
      ...(routes.data?.items ?? []).map((e) => ({ group: 'Routes', t: { target: 'route' as const, id: e.id, name: e.name, now: e.max_score } })),
      ...(sources.data?.items ?? []).filter((s) => s.status === 'active' || s.status === 'error').map((s) => ({ group: 'Your sources', t: { target: 'source' as const, id: s.id, name: s.name, now: hoursSince(s.last_synced_at) } })),
    ];
    return { highest: stories[0]?.score ?? null, list };
  }, [risks.data, suppliers.data, routes.data, sources.data]);
  const score = (n: number | null) => (n == null ? null : <span className="ak-score"><Level score={n} size={15} />{scoreText(n)}</span>);
  const rows = (group: string): Found[] => all.list.filter((x) => x.group === group).map(({ t, note }) => ({ id: t.id!, label: t.name, note, trail: t.target === 'source' ? undefined : score(t.now) }));
  const queries = [risks, suppliers, routes, sources];
  const bad = queries.find((q) => q.isError);
  return {
    highest: all.highest,
    groups: [
      { rows: [{ id: 'any', label: 'Any risk', note: 'The highest score of all your open risks', trail: score(all.highest) }] },
      ...['Suppliers', 'Risks', 'Routes', 'Your sources'].map((name) => ({ name, rows: rows(name) })),
    ],
    busy: queries.some((q) => q.isLoading),
    failed: bad ? { error: bad.error, retry: () => void bad.refetch() } : null,
    of: (id: string): Target => all.list.find((x) => x.t.id === id)?.t ?? ANY,
  };
}
