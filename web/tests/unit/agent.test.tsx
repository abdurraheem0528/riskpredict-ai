import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { server } from '../setup';
import { handlers } from '../fixtures/handlers';
import { API, WS } from '../fixtures/data';
import { answer, chats } from '../fixtures/assistant';

function boot(path = '/agent') {
  localStorage.setItem('rp.refresh', 'test-refresh-token');
  localStorage.setItem('rp.workspace', WS);
  __resetAuth();
  window.history.replaceState(null, '', path);
  render(<App client={makeQueryClient()} />);
  return userEvent.setup();
}

const button = (name: string) => screen.getByRole('button', { name });
const composer = () => screen.findByRole('textbox', { name: 'Message RiskPredict' });
const conversation = () => within(screen.getByRole('log', { name: 'Agent conversation' }));

describe('RiskPredict Agent', () => {
  it('opens a dedicated conversation from the dashboard and switches back to Executive', async () => {
    const user = boot('/dashboard');
    const views = await screen.findByRole('group', { name: 'View' });
    expect(within(views).getAllByRole('button').map(b => b.textContent)).toEqual(['Risk manager', 'Executive', 'Agent']);
    await user.click(button('Agent'));
    expect(await composer()).toHaveFocus();
    expect(window.location.pathname).toBe('/agent');
    expect(screen.queryByRole('group', { name: 'View' })).not.toBeInTheDocument();
    expect(conversation().getByText(/your personal RiskPredict assistant/)).toBeVisible();
    await user.click(button('Switch view'));
    await user.click(button('Executive'));
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeVisible();
    expect(button('Executive')).toHaveAttribute('aria-pressed', 'true');
    await user.click(button('Agent'));
    expect(await composer()).toBeVisible();
  });

  it('does not offer the manager view to an executive-only account', async () => {
    server.use(...handlers('active', { role: 'viewer', portalRole: 'executive' }));
    const user = boot('/executive');
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    await composer();
    await user.click(button('Switch view'));
    expect(screen.queryByRole('button', { name: 'Risk manager' })).not.toBeInTheDocument();
    expect(button('Executive')).toBeVisible();
  });

  it('prepares a question without sending, then sends on Enter and keeps the reply in the thread', async () => {
    const user = boot();
    const input = await composer();
    await user.click(button('Suggested questions'));
    const question = 'Which suppliers are most exposed?';
    await user.click(button(question));
    expect(input).toHaveValue(question);
    expect(conversation().queryByText(question)).not.toBeInTheDocument();
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    expect(input).toHaveValue(question + '\n');
    await user.keyboard('{Enter}');
    expect(await conversation().findByText(answer(question).text)).toBeVisible();
    expect(conversation().getByText(answer(question).text).closest('.ag-bubble')).toHaveClass('ag-enter');
    expect(conversation().getByText(question)).toBeVisible();
    expect(window.location.search).toMatch(/^\?chat=/);
    expect(input).toHaveValue('');
    await user.type(input, 'Which data sources?{Enter}');
    expect(await conversation().findByText(answer('sources').text)).toBeVisible();
    expect(conversation().getByText(answer('sources').text).closest('.ag-bubble')).toHaveClass('ag-enter');
    expect(conversation().getByText(question)).toBeVisible();
  });

  it('keeps drafts separate while searching and switching sessions', async () => {
    const user = boot();
    const input = await composer();
    await user.type(input, 'Draft for a new chat');
    await user.click(button('Search sessions'));
    await user.type(screen.getByRole('searchbox'), 'why');
    await user.click(await screen.findByRole('button', { name: chats[0].title }));
    expect(await conversation().findByText(answer('why').text)).toBeVisible();
    expect(conversation().getByText(answer('why').text).closest('.ag-bubble')).not.toHaveClass('ag-enter');
    expect(input).toHaveValue('');
    await user.type(input, 'Follow up');
    await user.click(button('New session'));
    expect(input).toHaveValue('Draft for a new chat');
    await user.click(button(chats[0].title));
    expect(input).toHaveValue('Follow up');
  });

  it('restores a failed message and lets the user retry', async () => {
    server.use(http.post(API + '/v1/assistant/messages', () =>
      HttpResponse.json({ code: 'ai_unavailable', detail: 'Please retry.' }, { status: 503 }), { once: true }));
    const user = boot();
    const input = await composer();
    await user.type(input, 'What if we close a port?{Enter}');
    expect(await conversation().findByRole('alert')).toHaveTextContent('Please retry.');
    expect(input).toHaveValue('What if we close a port?');
    await user.click(button('Try again'));
    expect(await conversation().findByText(answer('what if').text)).toBeVisible();
    expect(conversation().queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the draft when the user stops waiting for a response', async () => {
    server.use(http.post(API + '/v1/assistant/messages', async () => {
      await delay(300);
      return HttpResponse.error();
    }, { once: true }));
    const user = boot();
    const input = await composer();
    await user.type(input, 'Which supplier?{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Stop waiting' }));
    expect(input).toHaveValue('Which supplier?');
    expect(button('Send')).toBeEnabled();
    expect(conversation().queryByRole('alert')).not.toBeInTheDocument();
  });
});
