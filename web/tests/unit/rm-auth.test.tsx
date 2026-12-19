import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { NoWorkspace } from '../../src/screens/NoWorkspace';

function signedOut(path: string) {
  localStorage.clear();
  __resetAuth();
  window.history.replaceState(null, '', path);
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(<App client={client} />);
}

describe('Risk manager: signed-out pages (RM-Sign-in, RM-Sign-up, RM-Forgot, RM-No-workspace)', () => {
  it('sign in: Show reveals the password and Hide covers it again', async () => {
    signedOut('/sign-in');
    const pw = await screen.findByLabelText('Password');
    expect(pw).toHaveAttribute('type', 'password');
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(pw).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(pw).toHaveAttribute('type', 'password');
  });

  it('sign in: the example workspace sits beside the form and names the previewed role', async () => {
    signedOut('/sign-in');
    const ex = await screen.findByRole('complementary', { name: 'Example workspace' });
    expect(within(ex).getByRole('heading', { name: 'Sample supply network' })).toBeInTheDocument();
    expect(within(ex).getByText('Example workspace · Risk manager')).toBeInTheDocument();
  });

  it('sign up: four steps shown as a progress bar, roles explained before you choose', async () => {
    signedOut('/sign-up');
    const progress = await screen.findByRole('list', { name: 'Sign-up progress' });
    expect(within(progress).getAllByRole('listitem')).toHaveLength(4);
    expect(within(progress).getByText('Your details')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('heading', { name: 'Your details' })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Email'), 'ops@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('heading', { name: 'Where do you work?' })).toBeInTheDocument();
    const roles = screen.getByRole('group', { name: 'Role' });
    expect(within(roles).getAllByRole('radio')).toHaveLength(5);
    expect(within(roles).getByRole('radio', { name: /^Risk manager/ })).toBeChecked();
    expect(within(roles).getByText('Manage people, roles, security and alert settings.')).toBeInTheDocument();
  });

  it('sign up: the password rules tick as they are met', async () => {
    signedOut('/sign-up');
    await userEvent.type(await screen.findByLabelText('Email'), 'ops@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await userEvent.type(screen.getByLabelText('Company'), 'Acme');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    const rules = screen.getByRole('list', { name: 'Password rules' });
    expect(within(rules).getByText(/At least 12 characters/).closest('li')).not.toHaveClass('met');
    await userEvent.type(screen.getByLabelText('Password'), 'kestrel-supply-2026');
    await userEvent.type(screen.getByLabelText('Confirm password'), 'kestrel-supply-2025');
    expect(within(rules).getByText(/At least 12 characters/).closest('li')).toHaveClass('met');
    expect(within(rules).getByText(/Both passwords match/).closest('li')).not.toHaveClass('met');
    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument();
  });

  it('reset password: back to sign in from the first step', async () => {
    signedOut('/forgot-password');
    expect(await screen.findByRole('heading', { name: 'Reset password' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Return to sign in' })).toHaveAttribute('href', '/sign-in');
  });

  it('no workspace: says who is signed in and offers sign out or a new account', async () => {
    const client = makeQueryClient();
    client.setQueryData(['me'], { user: { email: 'mira.okafor@kestrel.test' }, memberships: [] });
    render(<QueryClientProvider client={client}><NoWorkspace /></QueryClientProvider>);
    expect(screen.getByRole('heading', { name: 'You are not in a workspace' })).toBeInTheDocument();
    expect(screen.getByText('mira.okafor@kestrel.test')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create a new account' })).toBeInTheDocument();
  });
});
