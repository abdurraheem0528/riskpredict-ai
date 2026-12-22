// Jobs on the Tasks screen: writing one, the page sending the run that waits, its steps and answer,
// Retry after a failure, what waits for approval and the team's tasks.
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeQueryClient } from '../../src/App';
import { __resetAuth, refresh } from '../../src/api/auth';
import type { S } from '../../src/api/queries';
import { SessionProvider } from '../../src/app/Session';
import { TasksView } from '../../src/screens/agent/views/Tasks';
import { agentViews } from '../fixtures/agent-views';
import { API, WS } from '../fixtures/data';
import { server } from '../setup';

const u = (p: string) => `${API}${p}`;
const AT = '2026-12-22T08:00:00Z';
const id = (n: number) => `7d1f3c2a-0000-4000-9000-0000000009${String(n).padStart(2, '0')}`;

const run = (state: S['AgentRun']['state'], more: Partial<S['AgentRun']> = {}): S['AgentRun'] => ({
  id: id(50), state, trigger: 'hand', steps: [], error: null, document_id: null, message_id: null,
  created_at: AT, started_at: AT, finished_at: null, ...more,
});
const job = (more: Partial<S['AgentTaskDetail']> = {}): S['AgentTaskDetail'] => ({
  id: id(1), title: 'Check sanctions', kind: 'job', state: 'active', summary: 'Every day at 8:00 am', report: null, watch: null,
  job: { instruction: 'Check sanctions every morning', research: false, only_new: false, give_tasks: false, post_channel_id: null, post_channel: null, cadence: 'daily', time: '08:00', timezone: 'UTC' },
  run: null, runs: [], chat_id: null, next_run_at: '2026-12-23T08:00:00Z', unread: 0, last_result: null, results: [], created_at: AT, updated_at: AT, ...more,
});

async function show(path: string, tasks: S['AgentTaskDetail'][], board?: Partial<S['AgentBoard']>) {
  const sent: string[] = [];
  const bodies: unknown[] = [];
  server.use(...agentViews({ empty: true }).handlers);
  const listed = () => tasks.map(({ results: _, runs: __, ...t }) => ({ ...t, run: __?.[0] ?? t.run }));
  server.use(
    http.get(u('/v1/agent/board'), () => HttpResponse.json({ approvals: { proposals: [], documents: [] }, team: { items: [], total: 0, overdue: 0 }, mode: 'assist', ...board })),
    http.get(u('/v1/agent/tasks'), () => HttpResponse.json({ items: listed(), unread: 0 })),
    http.get(u('/v1/agent/tasks/:id'), ({ params }) => HttpResponse.json(tasks.find((t) => t.id === params.id))),
    http.post(u('/v1/agent/tasks'), async ({ request }) => {
      bodies.push(await request.json());
      tasks.push(job());
      return HttpResponse.json(listed()[0], { status: 201 });
    }),
    http.post(u('/v1/agent/tasks/:id/run'), ({ params, request }) => {
      sent.push(new URL(request.url).searchParams.get('part') ?? '');
      const t = tasks.find((x) => x.id === params.id)!;
      t.runs = [run('done', { id: id(60 + sent.length), answer: 'No supplier is on a sanctions list.', finished_at: AT })];
      t.run = t.runs[0];
      return HttpResponse.json({ id: id(70), task_id: t.id, task_title: t.title, status: 'done', headline: 'No supplier is on a sanctions list.', detail: null,
        document_id: null, document_version: null, risk_id: null, due_at: AT, created_at: AT, read_at: null }, { status: 201 });
    }),
  );
  localStorage.setItem('rp.refresh', 'test-refresh-token');
  localStorage.setItem('rp.workspace', WS);
  __resetAuth();
  await refresh();
  window.history.replaceState(null, '', path);
  render(<QueryClientProvider client={makeQueryClient()}><SessionProvider loading={null} error={() => null} noWorkspace={null}><TasksView /></SessionProvider></QueryClientProvider>);
  return { sent, bodies };
}

beforeEach(() => localStorage.clear());

describe('Jobs', () => {
  it('starts a task written in one line', async () => {
    const data = await show('/agent?view=tasks&new=job&text=Check%20sanctions', []);
    const sheet = await screen.findByRole('dialog', { name: 'New task' });
    expect(within(sheet).getByRole('textbox', { name: 'What should I do?' })).toHaveValue('Check sanctions');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(data.bodies).toHaveLength(1));
    expect(data.bodies[0]).toMatchObject({ job: { instruction: 'Check sanctions', research: false, only_new: false } });
  });

  it('sends the run that is waiting, once, and shows its answer', async () => {
    const data = await show(`/agent?view=tasks&id=${id(1)}`, [job({ runs: [run('waiting')], run: run('waiting') })]);
    const panel = await screen.findByRole('region', { name: 'Task' });
    expect(await within(panel).findByText('No supplier is on a sanctions list.', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(data.sent).toEqual(['waiting']);
  });

  it('says why a run failed and retries it', async () => {
    const failed = run('failed', { id: id(51), error: 'It was interrupted.' });
    const data = await show(`/agent?view=tasks&id=${id(1)}`, [job({ runs: [failed], run: failed })]);
    expect(await screen.findByRole('region', { name: 'Failed' })).toBeInTheDocument();
    const panel = screen.getByRole('region', { name: 'Task' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Retry' }));
    expect(await within(panel).findByRole('button', { name: 'Run now' })).toBeInTheDocument();
    expect(data.sent).toEqual(['']);
  });

  it('shows documents to approve and the team’s overdue work, each with a way in', async () => {
    await show('/agent?view=tasks', [], {
      approvals: { proposals: [], documents: [{ post_id: id(2), channel_id: id(3), title: 'Board deck', from: 'Bilal', channel: 'supply', created_at: AT }] },
      team: { total: 1, overdue: 1, items: [{ kind: 'risk', id: id(4), title: 'Call the second source', about: 'Formosa Microcircuits', assignee: 'Sana', due_date: '2026-12-01', status: 'open', overdue: true, to: `/risks/${id(4)}` }] },
    });
    expect(await screen.findByRole('link', { name: /Board deck/ })).toHaveAttribute('href', `/agent?channel=${id(3)}`);
    expect(screen.getByRole('link', { name: /Call the second source.*Overdue/ })).toHaveAttribute('href', `/risks/${id(4)}`);
    expect(screen.getByRole('region', { name: 'What I tell you about' })).toBeInTheDocument();
  });
});
