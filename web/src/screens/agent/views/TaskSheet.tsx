// New task, or a change to one, as a sentence you complete: "Make an executive brief every week
// on Monday at 9:00 am." or "Tell me when Formosa Microcircuits reaches 60." The last line says
// it back in full, with when it runs next or where the value is now.
import { useMemo, useState } from 'react';
import { useEntities, useRisks, useSources } from '../../../api/queries';
import { KIND_NAME } from '../../../assistant/agent-cards';
import { placePhrase, scoreText } from '../../../lib/format';
import { timeZone, useTaskActions, type DocKind, type Report, type Task, type TaskInput, type Watch } from '../api';
import { Btn, ChooseDay, Choose, Field, Finder, FormError, Level, LimitScale, Seg, Sheet, Sym, type Choice, type Found } from './kit';
import { ABOUT, KINDS, WEEKDAYS, aKind, clockText, dayText, hoursText, isoDay, limitText, localDay, nextRun, ordinal, scheduleText, watchText } from './words';

type Cadence = Report['cadence'];
const CADENCES: Choice<Cadence>[] = [
  { value: 'once', label: 'once' }, { value: 'daily', label: 'every day' }, { value: 'weekdays', label: 'every weekday' },
  { value: 'weekly', label: 'every week' }, { value: 'monthly', label: 'every month' },
];
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
const MONTH_DAYS: Choice<number>[] = Array.from({ length: 31 }, (_, i) => ({ value: i + 1, label: i === 30 ? 'the last day' : `the ${ordinal(i + 1)}` }));
const HOURS = [6, 12, 24, 48, 72, 168];
const LIMITS = [40, 50, 60, 70, 80, 90];
const withOwn = (list: number[], own: number) => (list.includes(own) ? list : [...list, own].sort((a, b) => a - b));

/** What is watched, with its value now when it is known. */
type Target = { target: Watch['target']; id: string | null; name: string; now: number | null };
const ANY: Target = { target: 'any_risk', id: null, name: 'any risk', now: null };

export function TaskSheet({ ws, task, onClose, onSaved }: { ws: string; task?: Task; onClose: () => void; onSaved: (t: Task) => void }) {
  const act = useTaskActions(ws);
  const [kind, setKind] = useState<'report' | 'watch'>(task?.kind ?? 'report');
  const [title, setTitle] = useState(task?.title ?? '');
  const [report, setReport] = useState<Report>(() => task?.report ?? { document: 'executive_brief', cadence: 'weekly', time: '09:00', timezone: timeZone(), weekday: 0, month_day: 1, date: null });
  const [target, setTarget] = useState<Target>(() => (task?.watch ? { target: task.watch.target, id: task.watch.target_id ?? null, name: task.watch.target === 'any_risk' ? ANY.name : (task.watch.target_name ?? task.title), now: task.watch.current ?? null } : ANY));
  const [limit, setLimit] = useState(task?.watch?.threshold ?? 60);
  const [hours, setHours] = useState(task?.watch?.stale_hours ?? 24);
  const found = useTargets(ws, kind === 'watch');

  const tomorrow = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 1);
  const set = (r: Partial<Report>) => setReport((x) => ({ ...x, ...r }));
  const day = report.date ? localDay(report.date) : tomorrow;
  // Only what the choice uses is sent, and always on this device's clock.
  const schedule: Report = {
    document: report.document, cadence: report.cadence, time: report.time, timezone: timeZone(),
    ...(report.cadence === 'weekly' ? { weekday: report.weekday ?? 0 } : {}), ...(report.cadence === 'monthly' ? { month_day: report.month_day ?? 1 } : {}),
    ...(report.cadence === 'once' ? { date: isoDay(day) } : {}),
  };
  const next = nextRun(schedule);
  const now = target.target === 'any_risk' ? (found.highest ?? target.now) : target.now;
  const source = target.target === 'source';
  const watch: Watch = { target: target.target, ...(target.id ? { target_id: target.id } : {}), ...(source ? { stale_hours: hours } : { threshold: limit }) };

  const says = kind === 'report'
    ? next ? `${scheduleText(schedule)}, make ${aKind(schedule.document)}.${schedule.cadence === 'once' ? '' : ` Next: ${dayText(next)}.`}` : 'That time has passed. Choose a later one.'
    : `${watchText({ target: target.target, threshold: limit, stale_hours: hours }, target.name)}, tell me.${now == null ? '' : source ? ` It last updated ${now < 1 ? 'within the hour' : `${hoursText(now)} ago`}.`
      : now >= limit ? ` ${target.target === 'any_risk' ? 'The highest is' : 'It is'} already at ${scoreText(now)}.` : ` ${target.target === 'any_risk' ? 'The highest is' : 'It is'} at ${scoreText(now)} now.`}`;

  const save = () => {
    const name = title.trim();
    const done = { onSuccess: onSaved };
    if (!task) act.create.mutate({ ...(name ? { title: name } : {}), ...(kind === 'report' ? { report: schedule } : { watch }) } satisfies TaskInput, done);
    else {
      const same = kind === 'report' ? scheduleText(schedule) === scheduleText(task.report!) && schedule.document === task.report!.document && (task.report!.timezone === schedule.timezone || report === task.report)
        : task.watch!.target === watch.target && (task.watch!.target_id ?? null) === (watch.target_id ?? null) && (source ? task.watch!.stale_hours === hours : task.watch!.threshold === limit);
      if (same && (!name || name === task.title)) return onClose();
      act.update.mutate({ id: task.id, ...(name && name !== task.title ? { title: name } : {}), ...(same ? {} : kind === 'report' ? { report: schedule } : { watch }) }, done);
    }
  };
  const busy = act.create.isPending || act.update.isPending;
  const error = act.create.error ?? act.update.error;

  return (
    <Sheet title={task ? 'Edit task' : 'New task'} onClose={onClose} busy={busy}
      foot={<>
        <p className="say" role="status">{says}</p>
        <Btn onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn pri busy={busy} disabled={kind === 'report' && !next} onClick={save}>{task ? 'Save' : 'Create task'}</Btn>
      </>}>
      {!task && <Seg label="Kind of task" value={kind} onChange={setKind} options={[{ value: 'report', label: 'Make a document' }, { value: 'watch', label: 'Watch a limit' }]} />}
      {kind === 'report' ? (
        <div>
          <p className="say-it">
            <span>Make </span>
            <Choose inline first label="Document" value={report.document} text={aKind(report.document)} onChange={(document: DocKind) => set({ document })}
              options={KINDS.map((k) => ({ value: k, label: KIND_NAME[k], lead: <Sym name={k} size={18} /> }))} />{' '}
            <Choose inline label="How often" value={report.cadence} options={CADENCES} onChange={(cadence: Cadence) => set({ cadence })} />{' '}
            {report.cadence === 'weekly' && <><span>on </span><Choose inline label="Day" value={report.weekday ?? 0} options={WEEKDAYS.map((label, value) => ({ value, label }))} onChange={(weekday: number) => set({ weekday })} />{' '}</>}
            {report.cadence === 'monthly' && <><span>on </span><Choose inline label="Day of the month" value={report.month_day ?? 1} options={MONTH_DAYS} onChange={(month_day: number) => set({ month_day })} />{' '}</>}
            {report.cadence === 'once' && <><span>on </span><ChooseDay inline label="Date" value={day} min={new Date()} text={dayText(day)} onChange={(d) => set({ date: isoDay(d) })} />{' '}</>}
            <span>at </span>
            <Choose inline label="Time" value={report.time} options={(TIMES.includes(report.time) ? TIMES : [...TIMES, report.time].sort()).map((value) => ({ value, label: clockText(value) }))} onChange={(time: string) => set({ time })} />
          </p>
          <p className="about">{ABOUT[report.document]}.</p>
        </div>
      ) : (
        <div>
          <p className="say-it">
            <span>Tell me when </span>
            <Finder inline label="What to watch" placeholder="Search suppliers, risks, routes" text={target.name} picked={target.target === 'any_risk' ? 'any' : target.id}
              groups={found.groups} busy={found.busy} failed={found.failed} none="Nothing to watch yet. Connect or upload a supplier list first." onPick={(r) => setTarget(found.of(r.id))} />{' '}
            {source ? <><span>has not updated for </span><Choose inline label="Limit" value={hours} options={withOwn(HOURS, hours).map((value) => ({ value, label: hoursText(value) }))} onChange={(n: number) => setHours(n)} /></>
              : <><span>reaches </span><Choose inline label="Limit" value={limit} text={limitText(limit)} onChange={(n: number) => setLimit(n)}
                options={withOwn(LIMITS, limit).map((value) => ({ value, label: limitText(value), lead: <Level score={value} size={18} /> }))} /></>}
          </p>
          <LimitScale value={now} limit={source ? hours : limit} hours={source} name={target.target === 'any_risk' ? 'The highest risk' : target.name} onLimit={source ? undefined : setLimit} />
        </div>
      )}
      <Field label="Name">{(p) => <input {...p} className="ak-input" type="text" maxLength={120} value={title} placeholder={task?.title ?? 'Named for you if you leave this empty'} autoComplete="off" onChange={(e) => setTitle(e.target.value)} />}</Field>
      {error && !busy && <FormError error={error} />}
    </Sheet>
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
