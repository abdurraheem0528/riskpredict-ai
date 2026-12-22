// The Agent's window and conversation, on the invented company's fixtures (tests/fixtures/agent-chat.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { API, WS } from '../fixtures/data';
import { agentHandlers, channels, longChat, type AgentOptions } from '../fixtures/agent-chat';
import { server } from '../setup';

const main = () => document.getElementById('hx-main')!;
const nav = () => screen.getByRole('navigation', { name: 'Agent' });

async function boot(path = '/agent', opts: AgentOptions = {}) {
  server.use(...agentHandlers(opts));
  localStorage.setItem('rp.refresh', 'test-refresh-token');
  localStorage.setItem('rp.workspace', WS);
  __resetAuth();
  window.history.replaceState(null, '', path);
  render(<App client={makeQueryClient()} />);
  await screen.findByRole('navigation', { name: 'Agent' });
}

beforeEach(() => localStorage.clear());

describe('the frame', () => {
  it('has every place in the sidebar, with what is new, and keeps the place in the address', async () => {
    await boot();
    expect(screen.getByRole('heading', { level: 1, name: 'New chat' })).toBeInTheDocument();
    expect(await within(nav()).findByRole('link', { name: 'Tasks 1 new' })).toBeInTheDocument();
    expect(await within(nav()).findByRole('link', { name: 'supply-chain 2 unread' })).toHaveAttribute('href', `/agent?channel=${channels[0].id}`);
    expect(within(nav()).getByRole('link', { name: 'leadership private' })).toBeInTheDocument();
    const chats = within(nav()).getByRole('region', { name: 'Chats' });
    // pinned first, then the recent ones
    expect((await within(chats).findAllByRole('link')).slice(0, 3).map((a) => a.textContent)).toEqual([`${longChat.title}Pinned`, 'Supplier review for the auditPinned', 'What if the Suez Canal closes?']);
    await userEvent.click(within(nav()).getByRole('link', { name: /^Documents/ }));
    expect(window.location.search).toBe('?view=documents');
    expect(within(nav()).getByRole('link', { name: /^Documents/ })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(within(chats).getByRole('link', { name: 'Which data is late?' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Which data is late?' })).toBeInTheDocument();
    window.history.back();
    await waitFor(() => expect(window.location.search).toBe('?view=documents'));
  });

  it('renames, pins and deletes a chat, asking first before it deletes', async () => {
    await boot('/agent?chat=' + longChat.id);
    const chats = within(nav()).getByRole('region', { name: 'Chats' });
    await userEvent.click(await within(chats).findByRole('button', { name: 'Options for Which data is late?' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const field = within(screen.getByRole('dialog', { name: 'Rename chat' })).getByRole('textbox', { name: 'Name' });
    expect(field).toHaveFocus();
    await userEvent.clear(field);
    await userEvent.type(field, 'Late feeds{Enter}');
    expect(await within(chats).findByRole('link', { name: 'Late feeds' })).toBeInTheDocument();
    await userEvent.click(within(chats).getByRole('button', { name: 'Options for Late feeds' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Pin' }));
    expect(await within(chats).findByRole('link', { name: 'Late feeds Pinned' })).toBeInTheDocument();
    await userEvent.click(within(chats).getByRole('button', { name: `Options for ${longChat.title}` }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    const ask = screen.getByRole('alertdialog', { name: 'Delete this chat?' });
    expect(within(ask).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.click(within(ask).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(within(chats).queryByRole('link', { name: new RegExp(`^${longChat.title}`) })).toBeNull());
    // it was the open one: a new chat takes its place
    expect(window.location.pathname + window.location.search).toBe('/agent');
  });

  it('searches the chats with ⌘K', async () => {
    await boot();
    await userEvent.keyboard('{Meta>}k{/Meta}');
    const found = screen.getByRole('dialog', { name: 'Search chats' });
    await userEvent.type(within(found).getByRole('combobox'), 'taiwan');
    await waitFor(() => expect(within(found).getAllByRole('option')).toHaveLength(1));
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Which suppliers does the Taiwan Strait reach?' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Search chats' })).toBeNull();
  });

  it('switches between the three views, and comes back to the same place', async () => {
    await boot('/agent?view=memory');
    const views = screen.getByRole('group', { name: 'View' });
    expect(within(views).getAllByRole('button').map((b) => b.textContent)).toEqual(['Risk manager', 'Executive', 'Agent']);
    expect(within(views).getByRole('button', { name: 'Agent' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(within(views).getByRole('button', { name: 'Executive' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument());
    await userEvent.click(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name: 'Agent' }));
    expect(await screen.findByRole('navigation', { name: 'Agent' })).toBeInTheDocument();
    expect(window.location.search).toBe('?view=memory');
  });

  it('gives someone with only the Executive view that view and the Agent, and opens pages there', async () => {
    await boot('/agent', { role: 'viewer', portalRole: 'executive' });
    const views = screen.getByRole('group', { name: 'Executive or Agent' });
    expect(within(views).getAllByRole('button').map((b) => b.textContent)).toEqual(['Executive', 'Agent']);
    expect(screen.queryByText('Risk manager')).toBeNull();
    expect(screen.getByText('Executive, view only')).toBeInTheDocument();
    expect(main()).toBeInTheDocument();
  });
});

/** Every request to a path ending in `end`, as it goes out. */
function watch(end: string) {
  const seen: URL[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (url.pathname.endsWith(end)) seen.push(url);
  });
  return seen;
}
const box = () => screen.getByRole('textbox', { name: 'Message RiskPredict' });

describe('the conversation and its box', () => {
  afterEach(() => {
    server.events.removeAllListeners();
    vi.unstubAllGlobals();
  });

  it('shows each step as it happens, then the answer and its card', async () => {
    await boot('/agent', { pace: 400 });
    await userEvent.type(box(), 'Make a board deck{Enter}');
    expect(await screen.findByText('Checking your open risks')).toBeInTheDocument();
    expect(await screen.findByText('Making the board deck')).toBeInTheDocument();
    expect(await screen.findByRole('article', { name: 'Document: Board risk update' })).toBeInTheDocument();
    expect(screen.queryByText('Making the board deck')).toBeNull();
  });

  it('stops without asking the question a second time', async () => {
    await boot('/agent', { pace: 3000 });
    const asked = watch('/assistant/messages/stream');
    await userEvent.type(box(), 'What are our biggest risks?{Enter}');
    const stop = await screen.findByRole('button', { name: 'Stop' });
    await userEvent.click(stop);
    expect(await screen.findByText('You stopped this')).toBeInTheDocument();
    // the pressed button goes: a real browser would submit the form if it had become Send under the pointer
    expect(stop).not.toBeInTheDocument();
    expect(box()).toHaveValue('What are our biggest risks?');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it('says a limit once, without a number that goes stale beside the countdown', async () => {
    await boot();
    server.use(http.post(`${API}/v1/assistant/messages/stream`, () => HttpResponse.json(
      { type: 'about:blank', title: 'Too many requests', status: 429, code: 'rate_limited', detail: 'too many questions; wait a minute' }, { status: 429, headers: { 'Retry-After': '9' } })));
    await userEvent.type(box(), 'Why?{Enter}');
    const card = await screen.findByRole('alert');
    expect(card).toHaveTextContent('Too many questions in a short time.');
    expect(card).not.toHaveTextContent('wait a minute');
    expect(within(card).getByRole('button', { name: /^Try again in \d s$/ })).toBeDisabled();
  });

  it('keeps one line in the box on a phone', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 760px)', media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    await boot();
    expect(box()).toHaveAttribute('placeholder', 'Message RiskPredict');
  });

  it('says when there are more than five files, and a refused one takes no place', async () => {
    await boot();
    const user = userEvent.setup({ applyAccept: false });
    const file = (name: string) => new File(['x'], name);
    await user.upload(document.querySelector<HTMLInputElement>('input[type=file]')!, ['tool.exe', '1.txt', '2.txt', '3.txt', '4.txt', '5.txt', '6.txt'].map(file));
    const list = screen.getByRole('list', { name: 'With this message' });
    await waitFor(() => expect(within(list).queryByText('Reading')).toBeNull());
    expect(within(list).getAllByRole('listitem')).toHaveLength(5); // the refused one and four that fit this pick
    expect(screen.getByText('Up to 5 files at a time.')).toBeInTheDocument();
  });

  it('lists recent chats in the search before anything is typed', async () => {
    await boot();
    const asked = watch('/assistant/chats');
    await userEvent.keyboard('{Meta>}k{/Meta}');
    const found = screen.getByRole('dialog', { name: 'Search chats' });
    expect((await within(found).findAllByRole('option')).length).toBeGreaterThan(1);
    expect(asked.some((u) => u.searchParams.get('q') === '')).toBe(false);
  });

  it('speaks first, with what changed and answers to choose from', async () => {
    await boot();
    const log = screen.getByRole('log', { name: 'Conversation' });
    expect(await within(log).findByText(/While you were away, 2 new risks came up/)).toBeInTheDocument();
    expect(within(log).getByRole('link', { name: 'shipping through the Taiwan Strait' })).toHaveAttribute('href', expect.stringContaining('/risks/'));
    expect(within(log).getByText('Want me to walk you through it?')).toBeInTheDocument();
    expect(within(within(log).getByRole('list', { name: 'Answer with one of these' })).getAllByRole('button')).toHaveLength(2);
    // the names in its card are the app's own
    for (const row of [...log.querySelectorAll('.gc-row b')]) expect(row.textContent).toMatch(/ (through|in|at|near) |more change|swings|sanctions list|A flaw/);
  });

  it('says "View only" to a viewer, never "read only"', async () => {
    await boot('/agent', { role: 'viewer', portalRole: 'executive' });
    expect(screen.getByRole('button', { name: /^Workspace:/ })).toHaveTextContent('View only');
    expect(document.body).not.toHaveTextContent(/read only/i);
  });

  it('may use the microphone on our own pages only', () => {
    expect(readFileSync('public/_headers', 'utf8')).toContain('Permissions-Policy: camera=(), microphone=(self), geolocation=()');
  });
});
