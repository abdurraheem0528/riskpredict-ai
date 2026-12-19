import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { addRiskComment, createRiskTask, fetchRiskComments, fetchRiskTasks, updateRiskTask, type RiskTaskStatus } from '../api/portal';
import { errorText } from '../api/errors';
import { useToast } from '../app/Toast';
import { fmtHm, initials } from '../lib/format';
import { ErrorState, SkeletonRows } from '../ui/parts';
import './risk-tasks.css';

type Priority = 'low' | 'medium' | 'high' | 'critical';
const PRIORITIES: Priority[] = ['low', 'medium', 'high', 'critical'];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
/** "18 Dec" for a due date (a plain yyyy-mm-dd reads as that day, wherever the browser is). */
const dueText = (d: string) => dayMonth.format(/^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00`) : new Date(d));

export const riskTasksKey = (ws: string, riskId: string) => [ws, 'risk', riskId, 'tasks'];
export const riskCommentsKey = (ws: string, riskId: string) => [ws, 'risk', riskId, 'comments'];

/** How many tasks a risk has, for the Tasks & Comments button. Shares its cache with the panel. */
export function useRiskTaskCount(ws: string, riskId: string) {
  const q = useQuery({ queryKey: riskTasksKey(ws, riskId), queryFn: () => fetchRiskTasks(ws, riskId) });
  return q.data?.items.length ?? null;
}

/** Board RM-Risk-tasks: one panel under the risk with two tabs, Tasks and Comments. */
export function RiskCollaboration({ ws, riskId, editor }: { ws: string; riskId: string; editor: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [pane, setPane] = useState<'tasks' | 'comments'>('tasks');
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<Priority>('medium');
  const [due, setDue] = useState('');
  const [owner, setOwner] = useState('');
  const [comment, setComment] = useState('');

  const tasksQ = useQuery({ queryKey: riskTasksKey(ws, riskId), queryFn: () => fetchRiskTasks(ws, riskId) });
  const commentsQ = useQuery({ queryKey: riskCommentsKey(ws, riskId), queryFn: () => fetchRiskComments(ws, riskId) });
  const tasks = tasksQ.data?.items ?? [];
  const comments = commentsQ.data?.items ?? [];
  // The people already on this risk can own a new task.
  const people = [...new Set([...tasks.map((t) => t.assignee_name), ...comments.map((c) => c.author_name)].filter((x): x is string => !!x))].sort();

  const addTask = useMutation({
    mutationFn: () => createRiskTask(ws, riskId, { title: title.trim(), priority, ...(due ? { due_date: due } : {}), ...(owner ? { assignee_name: owner } : {}) }),
    onSuccess: () => {
      clearTask();
      void qc.invalidateQueries({ queryKey: riskTasksKey(ws, riskId) });
      toast({ text: 'Mitigation task created.' });
    },
    onError: (e) => toast({ text: errorText(e) }),
  });
  const patchTask = useMutation({
    mutationFn: (v: { taskId: string; status: RiskTaskStatus }) => updateRiskTask(ws, v.taskId, { status: v.status }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: riskTasksKey(ws, riskId) }),
    onError: (e) => toast({ text: errorText(e) }),
  });
  const addComment = useMutation({
    mutationFn: () => addRiskComment(ws, riskId, comment.trim()),
    onSuccess: () => {
      setComment('');
      void qc.invalidateQueries({ queryKey: riskCommentsKey(ws, riskId) });
      toast({ text: 'Comment posted.' });
    },
    onError: (e) => toast({ text: errorText(e) }),
  });

  const clearTask = () => { setTitle(''); setDue(''); setOwner(''); setPriority('medium'); };
  const submitTask = (e: FormEvent) => { e.preventDefault(); if (title.trim()) addTask.mutate(); };
  const submitComment = (e: FormEvent) => { e.preventDefault(); if (comment.trim()) addComment.mutate(); };

  return (
    <section className="rt-panel" aria-label="Mitigation tasks and comments">
      <div className="rt-seg" role="group" aria-label="Tasks or comments">
        <button type="button" aria-pressed={pane === 'tasks'} onClick={() => setPane('tasks')}>Tasks <span className="tnum">{tasks.length}</span></button>
        <button type="button" aria-pressed={pane === 'comments'} onClick={() => setPane('comments')}>Comments <span className="tnum">{comments.length}</span></button>
      </div>

      {pane === 'tasks' ? (
        <div className="rt-pane" key="tasks">
          {tasksQ.isPending ? (
            <SkeletonRows n={2} h={40} />
          ) : tasksQ.isError ? (
            <ErrorState error={tasksQ.error} title="Tasks did not load" retry={() => void tasksQ.refetch()} />
          ) : tasks.length === 0 ? (
            <p className="rt-none">No tasks on this risk yet.</p>
          ) : (
            <ul className="rt-list" aria-label="Tasks">
              {tasks.map((t) => {
                const meta = [t.assignee_name, `Priority: ${t.priority ?? 'medium'}`, t.due_date ? `Due ${dueText(t.due_date)}` : null].filter(Boolean) as string[];
                return (
                  <li key={t.id} className={`rt-tk${t.status === 'done' ? ' done' : ''}`}>
                    {editor ? (
                      <label className="rt-cb">
                        <input
                          type="checkbox"
                          checked={t.status === 'done'}
                          disabled={patchTask.isPending}
                          aria-label={`Mark done: ${t.title}`}
                          onChange={(e) => patchTask.mutate({ taskId: t.id, status: e.target.checked ? 'done' : 'open' })}
                        />
                        <i aria-hidden="true" />
                      </label>
                    ) : (
                      <span className={`rt-cb ro${t.status === 'done' ? ' on' : ''}`} aria-hidden="true"><i /></span>
                    )}
                    <span className="rt-t">
                      <b>{t.title}</b>
                      <small>{meta.map((m, i) => <span key={i}>{i > 0 && <span aria-hidden="true"> · </span>}{m}</span>)}</small>
                    </span>
                    {editor ? (
                      <select
                        aria-label={`Status of ${t.title}`}
                        value={t.status}
                        disabled={patchTask.isPending}
                        onChange={(e) => patchTask.mutate({ taskId: t.id, status: e.target.value as RiskTaskStatus })}
                      >
                        <option value="open">Open</option>
                        <option value="in_progress">In progress</option>
                        <option value="done">Done</option>
                      </select>
                    ) : (
                      <span className="rt-st">{t.status === 'in_progress' ? 'In progress' : cap(t.status)}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {editor ? (
            <form className="rt-add" aria-label="Add a task" onSubmit={submitTask}>
              <label className="rt-field">
                <span>New task</span>
                <input type="text" placeholder="Add a mitigation task..." value={title} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <div className="rt-r3">
                <label className="rt-field">
                  <span>Priority</span>
                  <select value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
                    {PRIORITIES.map((p) => <option key={p} value={p}>{cap(p)} priority</option>)}
                  </select>
                </label>
                <label className="rt-field">
                  <span>Due date</span>
                  <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
                </label>
                {people.length > 0 && (
                  <label className="rt-field">
                    <span>Owner</span>
                    <select value={owner} onChange={(e) => setOwner(e.target.value)}>
                      <option value="">No owner</option>
                      {people.map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </label>
                )}
              </div>
              <div className="rt-act">
                <button type="button" className="btn" onClick={clearTask} disabled={!title && !due && !owner}>Cancel</button>
                <button type="submit" className="btn pri" disabled={addTask.isPending || !title.trim()}>
                  {addTask.isPending && <span className="spin" />}Add task
                </button>
              </div>
            </form>
          ) : (
            <p className="rt-none">View only. Tasks can be added and changed by a risk manager or an admin.</p>
          )}
        </div>
      ) : (
        <div className="rt-pane" key="comments">
          {commentsQ.isPending ? (
            <SkeletonRows n={2} h={48} />
          ) : commentsQ.isError ? (
            <ErrorState error={commentsQ.error} title="Comments did not load" retry={() => void commentsQ.refetch()} />
          ) : comments.length === 0 ? (
            <p className="rt-none">No comments on this risk yet.</p>
          ) : (
            <ul className="rt-list" aria-label="Comments">
              {comments.map((c) => {
                const who = c.author_name || c.author_email || 'Team member';
                return (
                  <li key={c.id} className="rt-cm">
                    <span className="rt-av" aria-hidden="true">{initials(c.author_name, c.author_email ?? '')}</span>
                    <div>
                      <div className="rt-hd"><b>{who}</b>{c.created_at && <time className="tnum" dateTime={c.created_at}>{dayMonth.format(new Date(c.created_at))}, {fmtHm(c.created_at)}</time>}</div>
                      <p>{c.body}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {editor ? (
            <form className="rt-cmp" onSubmit={submitComment}>
              <label className="vh" htmlFor={`rt-c-${riskId}`}>Comment</label>
              <input id={`rt-c-${riskId}`} type="text" placeholder="Write a comment for your team..." value={comment} onChange={(e) => setComment(e.target.value)} />
              <button type="submit" className="btn pri sm" disabled={addComment.isPending || !comment.trim()}>Post</button>
            </form>
          ) : (
            <p className="rt-none">View only. Comments can be posted by a risk manager or an admin.</p>
          )}
        </div>
      )}
    </section>
  );
}
