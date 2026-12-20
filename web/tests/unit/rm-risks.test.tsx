import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../setup';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { API, WS, risks } from '../fixtures/data';
import { levelOf } from '../../src/lib/format';

function boot(path: string) {
  localStorage.clear();
  localStorage.setItem('rp.refresh', 'test-refresh-token');
  localStorage.setItem('rp.workspace', WS);
  __resetAuth();
  window.history.replaceState(null, '', path);
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(<App client={client} />);
}

async function panel() {
  await screen.findByText('Shipments through Bab el-Mandeb may be delayed or rerouted.');
  return screen.getByRole('complementary', { name: 'Risks' });
}

describe('Risk manager: Risks filters, sort and select (RM-Risks-filters)', () => {
  it('keeps search text on return and closes with Escape from the search field', async () => {
    boot('/risks');
    const p = await panel();
    await userEvent.type(within(p).getByRole('searchbox'), 'Mandeb');
    await userEvent.click(within(p).getByText('Shipments through Bab el-Mandeb may be delayed or rerouted.'));
    await waitFor(() => expect(location.pathname).toMatch(/^\/risks\//));
    const { navigate } = await import('../../src/lib/router');
    navigate('/register');
    const box = within(await panel()).getByRole('searchbox');
    expect(box).toHaveValue('Mandeb');
    await userEvent.click(box);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(location.pathname).toBe('/dashboard'));
  });

  it('the Category menu lists kinds of risk with counts and closes on Esc', async () => {
    boot('/risks');
    const p = await panel();
    const cat = within(p).getByRole('button', { name: 'Category: All 18 risks' });
    await userEvent.click(cat);
    expect(cat).toHaveAttribute('aria-expanded', 'true');
    const menu = within(p).getByRole('menu', { name: 'Category' });
    expect(within(menu).getByRole('menuitemradio', { name: /^All categories/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(menu).getAllByRole('menuitemradio').length).toBeGreaterThan(1);
    await userEvent.keyboard('{Escape}');
    expect(within(p).queryByRole('menu', { name: 'Category' })).not.toBeInTheDocument();
  });

  it('Filters: ticking a severity narrows the list, counts the filter and says what is shown', async () => {
    boot('/risks');
    const p = await panel();
    await userEvent.click(within(p).getByRole('button', { name: /^Filters/ }));
    const dialog = within(p).getByRole('dialog', { name: 'Filters' });
    const low = risks.filter((r) => levelOf(r.score) === 'low').length;
    await userEvent.click(within(dialog).getByRole('menuitemcheckbox', { name: new RegExp(`^Low ${low}$`) }));
    expect(within(dialog).getByRole('menuitemcheckbox', { name: /^Low/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(p).getByRole('button', { name: /^Filters/ })).toHaveTextContent('1');
    expect(within(p).getByText(/risks shown · Low$/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Clear filters' }));
    expect(within(p).getByText(/open risks · highest first$/)).toBeInTheDocument();
  });

  it('Filters: a status asks the server for that kind of risk', async () => {
    let asked: string | null = null;
    server.use(
      http.get(`${API}/v1/risks`, ({ request }) => {
        asked = new URL(request.url).searchParams.get('status');
        return HttpResponse.json({ items: [], next_cursor: null });
      }),
    );
    boot('/risks');
    await screen.findByRole('heading', { name: 'Risks to your business' });
    await userEvent.click(await screen.findByRole('button', { name: /^Filters/ }));
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: /^Dismissed/ }));
    await waitFor(() => expect(asked).toBe('acknowledged,dismissed,mitigating,open'));
    expect(await screen.findByRole('heading', { name: 'No risks with these filters' })).toBeInTheDocument();
  });

  it('no matches: the empty state names the search and offers a way back', async () => {
    boot('/risks');
    const p = await panel();
    await userEvent.type(within(p).getByRole('searchbox', { name: 'Search risks' }), 'port strike');
    expect(within(p).getByRole('heading', { name: 'No risks match “port strike”' })).toBeInTheDocument();
    expect(within(p).getByText(/^0 of 18 risks shown/)).toBeInTheDocument();
    await userEvent.click(within(p).getByRole('button', { name: 'Clear search' }));
    expect(within(p).getByRole('searchbox', { name: 'Search risks' })).toHaveValue('');
  });

  it('select mode: rows get checkboxes, Acknowledge sends each chosen risk, Dismiss asks first', async () => {
    const patched: { id: string; status: string }[] = [];
    server.use(
      http.patch(`${API}/v1/risks/:id`, async ({ params, request }) => {
        const b = (await request.json()) as { status: string };
        patched.push({ id: String(params.id), status: b.status });
        return HttpResponse.json({ ...risks.find((r) => r.id === params.id), status: b.status });
      }),
    );
    boot('/risks');
    const p = await panel();
    await userEvent.click(within(p).getByRole('button', { name: 'Select' }));
    const boxes = within(p).getAllByRole('checkbox');
    expect(boxes).toHaveLength(18);
    await userEvent.click(boxes[0]);
    await userEvent.click(boxes[1]);
    expect(within(p).getByText(/· 2 selected$/)).toBeInTheDocument();
    const bar = within(p).getByRole('region', { name: 'Selected risks' });
    expect(within(bar).getByText('2 selected')).toBeInTheDocument();

    await userEvent.click(within(bar).getByRole('button', { name: 'Dismiss' }));
    const ask = within(p).getByRole('alertdialog', { name: 'Dismiss 2 risks?' });
    expect(patched).toHaveLength(0);
    await userEvent.click(within(ask).getByRole('button', { name: 'Keep' }));

    await userEvent.click(within(p).getByRole('button', { name: 'Acknowledge' }));
    await waitFor(() => expect(patched).toHaveLength(2));
    expect(patched.every((x) => x.status === 'acknowledged')).toBe(true);
    expect(await screen.findByText('Acknowledged 2 risks')).toBeInTheDocument();
    await waitFor(() => expect(within(p).queryByRole('checkbox')).not.toBeInTheDocument());
  });
});

describe('Risk manager: risk actions, tasks and comments (RM-Risk-actions, RM-Risk-tasks)', () => {
  it('Dismiss asks first, and the reason goes to the comments', async () => {
    let status: string | null = null;
    let posted: string | null = null;
    server.use(
      http.patch(`${API}/v1/risks/:id`, async ({ params, request }) => {
        status = ((await request.json()) as { status: string }).status;
        return HttpResponse.json({ ...risks.find((r) => r.id === params.id), status });
      }),
      http.post(`${API}/v1/risks/:id/comments`, async ({ request }) => {
        posted = ((await request.json()) as { body: string }).body;
        return HttpResponse.json({ id: 'c-new', body: posted, author_name: 'Mira Okafor', created_at: new Date().toISOString() }, { status: 201 });
      }),
    );
    boot(`/risks/${risks[1].id}`);
    await screen.findByRole('heading', { name: 'New trade rules in the Netherlands could hold up goods at your 2 sites.' });
    await userEvent.click(screen.getByRole('button', { name: 'More actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Dismiss' }));
    const dlg = screen.getByRole('alertdialog', { name: 'Dismiss this risk?' });
    expect(status).toBeNull();
    await userEvent.type(within(dlg).getByLabelText(/Reason, optional/), 'Supplier confirmed the goods cleared.');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Dismiss risk' }));
    await waitFor(() => expect(status).toBe('dismissed'));
    await waitFor(() => expect(posted).toBe('Supplier confirmed the goods cleared.'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('Dismiss: Cancel and Esc close the dialog without changing anything', async () => {
    boot(`/risks/${risks[1].id}`);
    await screen.findByRole('heading', { name: 'New trade rules in the Netherlands could hold up goods at your 2 sites.' });
    await userEvent.click(screen.getByRole('button', { name: 'More actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Dismiss' }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'More actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Dismiss' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('tasks: a tick marks a task done and the two tabs switch', async () => {
    const changes: string[] = [];
    server.use(
      http.patch(`${API}/v1/tasks/:id`, async ({ request }) => {
        const b = (await request.json()) as { status: string };
        changes.push(b.status);
        return HttpResponse.json({ id: 't', title: 'x', status: b.status });
      }),
    );
    boot(`/risks/${risks[1].id}`);
    await screen.findByRole('heading', { name: 'New trade rules in the Netherlands could hold up goods at your 2 sites.' });
    await userEvent.click(screen.getByRole('button', { name: /^Tasks & Comments/ }));
    const collab = await screen.findByRole('region', { name: 'Mitigation tasks and comments' });
    const tabs = within(collab).getByRole('group', { name: 'Tasks or comments' });
    expect(within(tabs).getByRole('button', { name: /^Tasks/ })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.type(within(collab).getByLabelText('New task'), 'Price air freight');
    await userEvent.click(within(collab).getByRole('button', { name: 'Add task' }));
    const box = await within(collab).findByRole('checkbox', { name: 'Mark done: Price air freight' });
    await userEvent.click(box);
    await waitFor(() => expect(changes.length).toBeGreaterThan(0));
    await userEvent.click(within(tabs).getByRole('button', { name: /^Comments/ }));
    expect(within(tabs).getByRole('button', { name: /^Comments/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(collab).getByLabelText('Comment')).toBeInTheDocument();
  });
});
