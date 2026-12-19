import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { API, WS, user } from '../fixtures/data';
import { server } from '../setup';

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

describe('Risk Manager system states', () => {
  it('the not-found screen sends the viewer to the right parts of their workspace', async () => {
    boot('/invalid-route');
    const page = await screen.findByRole('region', { name: 'Unknown address' });
    expect(within(page).getByRole('heading', { name: 'This page does not exist' })).toBeInTheDocument();
    await userEvent.click(within(page).getByRole('link', { name: 'Open Risks' }));
    expect(await screen.findByRole('heading', { name: 'Risks to your business' })).toBeInTheDocument();
  });

  it('a rejected refresh clears credentials and only shows sign-in recovery, not a workspace', async () => {
    server.use(http.post(`${API}/v1/auth/refresh`, () => HttpResponse.json({ status: 401 }, { status: 401 })));
    boot('/register');
    const expired = await screen.findByRole('alertdialog', { name: 'Your session has expired' });
    expect(localStorage.getItem('rp.refresh')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    await userEvent.click(within(expired).getByRole('button', { name: 'Sign in again' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/sign-in');
  });

  it('signed-in people with no workspace reach the approved recovery screen', async () => {
    server.use(http.get(`${API}/v1/me`, () => HttpResponse.json({ user, memberships: [] })));
    boot('/register');
    expect(await screen.findByRole('heading', { name: 'You are not in a workspace' })).toBeInTheDocument();
    expect(screen.getByText(user.email)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create a new account' })).toBeInTheDocument();
  });

  it('announces going offline and clears the notice after reconnecting', async () => {
    boot('/risks');
    await screen.findByRole('heading', { name: 'Risks to your business' });
    const real = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    try {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
      fireEvent(window, new Event('offline'));
      expect(screen.getByText('You’re offline.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Retry now' })).toBeInTheDocument();
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
      fireEvent(window, new Event('online'));
      expect(screen.queryByText('You’re offline.')).not.toBeInTheDocument();
    } finally {
      if (real) Object.defineProperty(navigator, 'onLine', real);
      else Reflect.deleteProperty(navigator, 'onLine');
    }
  });
});

describe('Risk Manager keyboard shortcuts', () => {
  it('opens shortcut help, returns focus, ignores typing and jumps to the chosen screen', async () => {
    boot('/register');
    await screen.findByRole('heading', { name: 'Risks to your business' });
    const search = screen.getByRole('searchbox', { name: 'Search risks' });
    await userEvent.type(search, '?gs');
    expect(search).toHaveValue('?gs');
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).not.toBeInTheDocument();
    const sidebar = screen.getByRole('button', { name: 'Hide sidebar' });
    sidebar.focus();
    await userEvent.keyboard('?');
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(dialog).getByRole('button', { name: 'Close keyboard shortcuts' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(sidebar).toHaveFocus();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.keyDown(sidebar, { key: '\\', code: 'Backslash', ctrlKey: true });
    expect(screen.getByRole('button', { name: 'Show sidebar' })).toBeInTheDocument();
    await userEvent.keyboard('gs');
    expect(window.location.pathname).toBe('/scenarios');
  });
});
