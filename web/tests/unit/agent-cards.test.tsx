// The cards for what the Agent did: what each one says, and that its buttons do what they say.
import type { ReactElement } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { makeQueryClient } from '../../src/App';
import { __resetAuth, refresh } from '../../src/api/auth';
import { SessionProvider } from '../../src/app/Session';
import { AppNames, CardView } from '../../src/assistant/cards';
import { dayWords, taskNow } from '../../src/assistant/agent-cards';
import type { Message } from '../../src/assistant/api';
import * as agent from '../../src/screens/agent/api';
import { API, WS, risks } from '../fixtures/data';
import { riskCard, story } from '../fixtures/assistant';
import { agentHandlers, cards, deck, formosa, longChat, weekly } from '../fixtures/agent-chat';
import { server } from '../setup';

const messageOf = (kind: string) => longChat.messages.find((m) => m.cards?.some((c) => c.kind === kind))!;

async function show(ui: ReactElement) {
  localStorage.setItem('rp.refresh', 'test-refresh-token');
  localStorage.setItem('rp.workspace', WS);
  __resetAuth();
  await refresh();
  const client = makeQueryClient();
  render(<QueryClientProvider client={client}><SessionProvider loading={null} error={() => null} noWorkspace={null}>{ui}</SessionProvider></QueryClientProvider>);
  await waitFor(() => expect(document.querySelector('.gc, .gc-open')).not.toBeNull());
  return client;
}

beforeEach(() => server.use(...agentHandlers()));

describe('the Agent’s cards', () => {
  it('a document opens in Documents and downloads the version the answer is about, usual format first', async () => {
    const save = vi.spyOn(agent, 'saveFile').mockResolvedValue();
    await show(<CardView card={cards.document} />);
    const card = screen.getByRole('article', { name: 'Document: Board risk update' });
    expect(card).toHaveTextContent('18 open risks, highest 61 (High)');
    expect(within(card).getByRole('link', { name: 'Open' })).toHaveAttribute('href', `/agent?view=documents&id=${deck.id}`);
    await userEvent.click(within(card).getByRole('button', { name: 'Download as PowerPoint' }));
    expect(save).toHaveBeenLastCalledWith(WS, `/v1/agent/documents/${deck.id}/download?format=pptx&version=1`);
    await userEvent.click(within(card).getByRole('button', { name: 'Other formats' }));
    expect(screen.getByRole('menuitem', { name: 'PDF' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(save).toHaveBeenLastCalledWith(WS, `/v1/agent/documents/${deck.id}/download?format=pdf&version=1`);
    save.mockRejectedValueOnce(new Error('x'));
    await userEvent.click(within(card).getByRole('button', { name: 'Download as PowerPoint' }));
    expect(await within(card).findByRole('alert')).toHaveTextContent('The file did not download.');
    save.mockRestore();
  });

  it('a task runs, says what came of it, and pauses; a deleted one says so', async () => {
    await show(<><CardView card={cards.report} /><CardView card={{ kind: 'task', task: { ...formosa, id: 'gone', title: 'Old watch' } }} /></>);
    const card = screen.getByRole('article', { name: 'Task: Weekly risk brief' });
    expect(card).toHaveTextContent(/Every Monday at 9:00 am · Next: \w+/);
    await userEvent.click(within(card).getByRole('button', { name: 'Run now' }));
    expect(await within(card).findByRole('status')).toHaveTextContent('Weekly risk brief is ready, version 4');
    expect(within(card).getByRole('link', { name: 'Open document' })).toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', { name: 'Pause' }));
    expect(await within(card).findByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(card).toHaveTextContent('Every Monday at 9:00 am · Paused');
    const gone = screen.getByRole('article', { name: 'Task: Old watch' });
    expect(gone).toHaveTextContent('This task was deleted.');
    expect(within(gone).queryByRole('button')).toBeNull();
  });

  it('a saved note can be undone, and a forgotten one brought back', async () => {
    await show(<><CardView card={cards.note} /><CardView card={cards.forgotten} /></>);
    const saved = screen.getByRole('article', { name: /Show spend in US dollars/ });
    expect(saved).toHaveTextContent('Remembered');
    await userEvent.click(within(saved).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(saved).toHaveTextContent('No longer remembered'));
    const forgotten = screen.getByRole('article', { name: /Leave cyber risks out/ });
    expect(forgotten).toHaveTextContent('Forgotten');
    await userEvent.click(within(forgotten).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(forgotten).toHaveTextContent('Remembered again'));
  });

  it('changes show each risk with its score before and after, and how many more there are', async () => {
    await show(<CardView card={cards.changes} />);
    const card = screen.getByRole('article', { name: /^What changed since/ });
    expect(within(card).getByRole('link', { name: 'Shipping through the Taiwan Strait, Formosa Microcircuits. Up 25, from 37 Low to 62 High.' })).toHaveAttribute('href', `/risks/${risks[0].id}`);
    expect(within(card).getByRole('link', { name: 'Trade policy in China, Shenzhen Lumen Optics. New, now 45 Medium.' })).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Shipping at Kao-Hsiung, Kaohsiung to Rotterdam. Closed, was 41 Medium.' })).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: '1 more change' })).toHaveAttribute('href', '/register');
  });

  it('a proposal does nothing until it is confirmed, then says it is done with a way to see it', async () => {
    const message = messageOf('proposal');
    const seen: Message[] = [];
    const client = await show(<CardView card={message.cards![0]} message={message.id} index={0} onMessage={(m) => seen.push(m)} />);
    const refetch = vi.spyOn(client, 'invalidateQueries');
    const card = screen.getByRole('article');
    expect(card).toHaveTextContent('Its status changes from Open to Acknowledged for everyone in Kestrel Components.');
    await userEvent.click(within(card).getByRole('button', { name: 'Acknowledge' }));
    expect(await within(card).findByText('Acknowledged')).toBeVisible();
    expect(within(card).getByRole('link', { name: 'Open risk' })).toHaveAttribute('href', `/risks/${risks[0].id}`);
    expect(within(card).queryByRole('button')).toBeNull();
    expect(seen[0].id).toBe(message.id);
    // a changed risk is fetched again everywhere
    expect(refetch).toHaveBeenCalledWith({ queryKey: [WS] });
  });

  it('a proposal that fails keeps both choices and says why; Not now changes nothing', async () => {
    const message = messageOf('proposal');
    server.use(http.post(`${API}/v1/assistant/messages/:m/proposals/:i`, () => HttpResponse.json(
      { type: 'about:blank', title: 'No', status: 403, code: 'forbidden', detail: 'You have view only access here.' }, { status: 403 }), { once: true }));
    await show(<CardView card={message.cards![1]} message={message.id} index={1} />);
    const card = screen.getByRole('article', { name: 'To confirm: Post to #supply-chain' });
    await userEvent.click(within(card).getByRole('button', { name: 'Post to #supply-chain' }));
    expect(await within(card).findByRole('alert')).toHaveTextContent('You have view only access here.');
    expect(within(card).getByRole('button', { name: 'Try again' })).toBeEnabled();
    await userEvent.click(within(card).getByRole('button', { name: 'Not now' }));
    expect(await within(card).findByRole('status')).toHaveTextContent('Not done. Nothing was changed.');
    expect(within(card).queryByRole('button')).toBeNull();
  });

  it('a proposal away from its conversation has no buttons, and a page card is one link', async () => {
    await show(<><CardView card={cards.status} /><CardView card={cards.open} /></>);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link', { name: 'Open Risks' })).toHaveAttribute('href', '/register');
  });
});

it('calls a risk what the app calls it in the Agent; the map panel keeps the place', async () => {
  const item = { ...story(risks[0]), name: 'Shipping through Bab el-Mandeb', place: 'Bab el-Mandeb' };
  const card = { kind: 'risks' as const, items: [item], total: 1, left_out: 0, left_out_by_category: [] };
  // a card stored before the server sent the name builds it from where the risk is
  const older = { ...card, items: [{ ...item, id: risks[1].id, name: undefined }] };
  await show(<><AppNames.Provider value><CardView card={card} /><CardView card={older} /></AppNames.Provider><CardView card={card} /><CardView card={cards.open} /></>);
  const titles = [...document.querySelectorAll('.arow .ap')].map((e) => e.textContent);
  expect(titles[0]).toBe('Shipping through Bab el-Mandeb');
  expect(titles[1]).not.toBe('Bab el-Mandeb');
  expect(titles[2]).toBe('Bab el-Mandeb');
});

it('names a feed and a source’s kind in words, and says "updated" in the Agent', async () => {
  const sources = { kind: 'sources' as const, sources: [{ id: 'a', name: 'Suppliers', kind: 'upload' as const, status: 'active' as const, entity_count: 12, last_synced_at: new Date().toISOString() }], feeds: { live: 6, total: 6, line: '6 of 6 feeds live' } };
  const risk = { ...riskCard.risk, evidence: [{ headline: 'Drills near Taiwan', source: 'gdelt', published_at: null, url: null, still_in_feeds: true }] };
  await show(<AppNames.Provider value><CardView card={sources} /><CardView card={{ kind: 'risk', risk }} /><CardView card={cards.open} /></AppNames.Provider>);
  expect(screen.getByRole('article', { name: 'Sources' })).toHaveTextContent('Uploaded file · 12 rows');
  expect(screen.getByRole('article', { name: 'Sources' })).toHaveTextContent('Updated just now');
  expect(screen.getByRole('article', { name: 'Risk answer' })).toHaveTextContent('GDELT');
});

it('says when, and where a watch stands, in words', () => {
  const now = new Date(2026, 11, 22, 10);
  expect(dayWords(new Date(2026, 11, 22, 18).toISOString(), now)).toBe('today');
  expect(dayWords(new Date(2026, 11, 23, 9).toISOString(), now)).toBe('tomorrow');
  expect(dayWords(new Date(2026, 11, 28, 9).toISOString(), now)).toBe('Monday 28 December');
  expect(taskNow(formosa)).toBe('Now 37');
  expect(taskNow({ ...weekly, state: 'paused' })).toBe('Paused');
  expect(taskNow({ ...formosa, watch: { ...formosa.watch!, target: 'source', current: 5 } })).toBe('Updated 5 hours ago');
});
