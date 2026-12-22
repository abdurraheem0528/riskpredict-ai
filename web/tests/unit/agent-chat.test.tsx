// The Agent's window and conversation, on the invented company's fixtures (tests/fixtures/agent-chat.ts).
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { WS } from '../fixtures/data';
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
