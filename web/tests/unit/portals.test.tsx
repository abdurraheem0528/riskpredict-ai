import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../setup';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { handlers } from '../fixtures/handlers';
import { WS, risks } from '../fixtures/data';

function boot(path: string, signedIn = true) {
  localStorage.clear();
  if (signedIn) {
    localStorage.setItem('rp.refresh', 'test-refresh-token');
    localStorage.setItem('rp.workspace', WS);
  }
  __resetAuth();
  window.history.replaceState(null, '', path);
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(<App client={client} />);
}

describe('portals', () => {
  it('hides admin and setup writes for an owner with an Executive account', async () => {
    server.use(...handlers('new', { role: 'owner', portalRole: 'executive' }));
    boot('/dashboard');
    expect(await screen.findByText(/You can view this workspace/)).toHaveTextContent('New workspace');
    expect(screen.queryByText('Connect a source')).toBeNull();
    expect(screen.queryByText('Check how we read it')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Connect a source' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Admin' })).not.toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name: 'Executive' }));
    expect(await screen.findByText(/This workspace is read-only.*New workspace/)).toBeInTheDocument();
    expect(screen.queryByText('Map your first supplier')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Admin' })).not.toBeInTheDocument();
  });

  it('explains why an Executive owner cannot open Admin directly', async () => {
    server.use(...handlers('active', { role: 'owner', portalRole: 'executive' }));
    boot('/admin');
    expect(await screen.findByText(/Executive accounts have read-only access/)).toBeInTheDocument();
  });

  it('retries profile loading instead of assuming a risk manager role', async () => {
    server.use(http.get('*/v1/auth/profile', () => new HttpResponse(null, { status: 503 }), { once: true }));
    boot('/admin');
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await within(await screen.findByRole('navigation', { name: 'Admin sections' })).findByRole('button', { name: 'Users' })).toBeInTheDocument();
  });

  it('creates a compliance task with the server status vocabulary', async () => {
    boot('/compliance');
    await userEvent.click(await screen.findByRole('tab', { name: 'Tasks' }));
    await userEvent.click(await screen.findByRole('button', { name: 'New task' }));
    await userEvent.type(screen.getByLabelText('Task title'), 'Check test waybill');
    await userEvent.click(screen.getByRole('button', { name: 'Create task' }));
    expect(await screen.findByText('Check test waybill')).toBeInTheDocument();
  });

  it('does not award a score before the first regulation', async () => {
    server.use(
      http.get('*/v1/compliance/summary', () => HttpResponse.json({ compliance_index: 100, regulations_count: 0 })),
      http.get('*/v1/compliance/regulations', () => HttpResponse.json({ items: [] })),
    );
    boot('/compliance');
    expect(await screen.findByText('Not assessed')).toBeInTheDocument();
    expect(screen.getByText('No regulations tracked')).toBeInTheDocument();
  });

  it('distinguishes a failed task request from an empty checklist', async () => {
    server.use(http.get('*/v1/compliance/tasks', () => new HttpResponse(null, { status: 503 })));
    boot('/compliance');
    await userEvent.click(await screen.findByRole('tab', { name: 'Tasks' }));
    expect(await screen.findByText('Could not load compliance tasks')).toBeInTheDocument();
  });

  it('keeps sign-in off the map and lets people preview each role', async () => {
    boot('/sign-in', false);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    // Standalone Auth Portal renders off the map (no MapRoot .mapbox mounted)
    expect(document.querySelector('.mapbox')).toBeNull();

    const portalGroup = screen.getByRole('group', { name: 'Select portal' });
    for (const label of ['Risk Manager', 'Compliance', 'Executive', 'System Admin']) {
      expect(within(portalGroup).getByRole('button', { name: new RegExp(label) })).toBeInTheDocument();
    }

    const complianceTab = within(portalGroup).getByRole('button', { name: /Compliance/ });
    await userEvent.click(complianceTab);
    expect(complianceTab).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Example workspace · Compliance officer')).toBeInTheDocument();
    expect(screen.getByText('Check which suppliers still owe you evidence before the next audit.')).toBeInTheDocument();
  });

  it('uses the signed-in membership even when a different preview is selected', async () => {
    server.use(...handlers('active', { portalRole: 'compliance_officer' }));
    boot('/sign-in', false);
    await userEvent.click(await screen.findByRole('button', { name: /Executive/ }));
    await userEvent.type(screen.getByLabelText('Email'), 'mira.okafor@kestrel.test');
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse battery');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(window.location.pathname).toBe('/compliance'));
  });

  it('keeps details across steps and creates the workspace only after inbox verification', async () => {
    boot('/sign-up', false);
    const next = () => userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await userEvent.type(await screen.findByLabelText('Email'), 'ops@example.test');
    await next();
    await userEvent.type(screen.getByLabelText('Company'), 'Acme');
    await userEvent.click(screen.getByRole('radio', { name: /Compliance officer/ }));
    await next();
    expect(screen.getByRole('button', { name: 'Send verification code' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByLabelText('Company')).toHaveValue('Acme');
    expect(screen.getByRole('radio', { name: /Compliance officer/ })).toBeChecked();
    await next();
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse battery');
    await userEvent.type(screen.getByLabelText('Confirm password'), 'correct horse battery');
    await userEvent.click(screen.getByRole('button', { name: 'Send verification code' }));
    const code = await screen.findByLabelText('Verification code');
    expect(window.location.pathname).toBe('/sign-up');
    const verify = screen.getByRole('button', { name: 'Verify and create workspace' });
    expect(verify).toBeDisabled();
    await userEvent.type(code, '123456');
    await userEvent.click(verify);
    expect(await screen.findByText('That code is incorrect or expired.')).toBeInTheDocument();
    await userEvent.clear(code);
    await userEvent.type(code, '027314');
    await userEvent.click(verify);
    await waitFor(() => expect(window.location.pathname).toBe('/compliance'));
  });

  it('/forgot-password completes the 2-step verification and password reset flow', async () => {
    boot('/forgot-password', false);
    expect(await screen.findByRole('heading', { name: 'Reset password' })).toBeInTheDocument();
    expect(document.querySelector('.mapbox')).toBeNull();

    await userEvent.type(screen.getByLabelText('Email'), 'mira.okafor@kestrel.test');
    await userEvent.click(screen.getByRole('button', { name: 'Send reset code' }));

    const codeInput = await screen.findByLabelText('Verification code');
    expect(screen.queryByText('482910')).not.toBeInTheDocument();

    await userEvent.type(codeInput, '482910');
    await userEvent.type(screen.getByLabelText('New password'), 'fresh horse battery staple');
    await userEvent.type(screen.getByLabelText('Confirm password'), 'fresh horse battery staple');
    await userEvent.click(screen.getByRole('button', { name: 'Update password' }));

    expect(await screen.findByText('Password updated')).toBeInTheDocument();
  });

  it('/compliance renders Compliance Index, regulations, tasks, and audit logs', async () => {
    boot('/compliance');
    // Compliance Index score from fixture summary
    expect((await screen.findAllByText(/Compliance/i)).length).toBeGreaterThan(0);
    expect((await screen.findAllByText(/\b84\b/)).length).toBeGreaterThan(0);
    // Regulations matrix renders fixture regulation
    expect((await screen.findAllByText(/EU-CBAM/)).length).toBeGreaterThan(0);

    // Tasks tab/section renders fixture compliance task
    const tasksTab =
      screen.queryAllByRole('tab', { name: /tasks|checklist/i })[0] ??
      screen.queryAllByRole('button', { name: /tasks|checklist/i })[0];
    if (tasksTab) await userEvent.click(tasksTab);
    expect((await screen.findAllByText(/Collect updated end-user export declarations/)).length).toBeGreaterThan(0);

    // Audit log tab/section renders fixture audit entry
    const auditTab =
      screen.queryAllByRole('tab', { name: /audit/i })[0] ??
      screen.queryAllByRole('button', { name: /audit/i })[0];
    if (auditTab) await userEvent.click(auditTab);
    expect((await screen.findAllByText('Regulation created')).length).toBeGreaterThan(0);
  });

  it('/admin Risk manager view keeps real data and existing admin workflows', async () => {
    boot('/admin');
    expect(await screen.findByRole('heading', { name: 'Overview and system health' })).toBeInTheDocument();
    expect(screen.getAllByText('9 of 10').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Manage data sources' })).toHaveAttribute('href', '/connect');

    const nav = within(screen.getByRole('navigation', { name: 'Admin sections' }));
    await userEvent.click(nav.getByRole('button', { name: 'Users' }));
    expect(await screen.findByText('nina.patel@kestrel.test')).toBeInTheDocument();
    const selfRow = screen.getByText('mira.okafor@kestrel.test').closest('tr')!;
    await userEvent.click(within(selfRow).getByRole('button', { name: /^Actions for / }));
    expect(within(selfRow).getByRole('menuitem', { name: 'Change role' })).toBeDisabled();

    const ninaRow = screen.getByText('nina.patel@kestrel.test').closest('tr')!;
    await userEvent.click(within(ninaRow).getByRole('button', { name: /^Actions for / }));
    await userEvent.click(within(ninaRow).getByRole('menuitem', { name: 'Change role' }));
    const editor = within(screen.getByRole('dialog', { name: /Change role for/ }));
    const saveRoleBtn = editor.getByRole('button', { name: 'Save role change' });
    expect(saveRoleBtn).toBeDisabled();
    await userEvent.type(editor.getByLabelText(/Audit reason/i), 'Promoted to oversee workspace compliance audits');
    expect(saveRoleBtn).toBeEnabled();
    await userEvent.click(saveRoleBtn);
    expect(await screen.findByText('User role updated and recorded in audit trail.')).toBeInTheDocument();

    await userEvent.click(nav.getByRole('button', { name: 'Roles and permissions' }));
    expect(await screen.findByRole('heading', { name: 'Roles and permissions' })).toBeInTheDocument();
    expect(screen.getByText(/Executive is view only everywhere/)).toBeInTheDocument();

    await userEvent.click(nav.getByRole('button', { name: 'Alerts' }));
    expect(await screen.findByRole('heading', { name: 'Alert thresholds and templates' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'SMS' }));
    expect(screen.getByRole('tab', { name: 'SMS' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('checkbox', { name: 'Template active' })).not.toBeInTheDocument();

    await userEvent.click(nav.getByRole('button', { name: 'Security' }));
    expect(await screen.findByRole('heading', { name: 'Security' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Set up 2FA Authenticator' }));
    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
    expect(screen.getByText(/otpauth:\/\/totp\//)).toBeInTheDocument();

    await userEvent.click(nav.getByRole('button', { name: 'Audit' }));
    expect(await screen.findByRole('heading', { name: 'Audit trail' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
    expect(within(screen.getByRole('combobox', { name: 'Filter by action' })).getByRole('option', { name: 'admin.security_updated' })).toBeInTheDocument();
    expect((await screen.findAllByText('security.policy_updated')).length).toBeGreaterThan(0);
  });

  it('keeps classic Admin in Executive view for users who can administer', async () => {
    boot('/admin?view=executive');
    expect(await screen.findByRole('heading', { name: 'Users & Role Assignment' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Admin navigation' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Admin sections' })).not.toBeInTheDocument();
  });

  it('/admin shows the manager permission screen and does not expose admin controls', async () => {
    server.use(...handlers('active', { role: 'viewer' }));
    boot('/admin');
    const denied = await screen.findByRole('region', { name: '403 Access Restricted' });
    expect(within(denied).getByRole('heading', { name: 'You don’t have access to Admin' })).toBeInTheDocument();
    expect(within(denied).getByRole('link', { name: 'Back to the map' })).toHaveAttribute('href', '/dashboard');
    expect(screen.queryByRole('button', { name: 'Users & Roles' })).not.toBeInTheDocument();
  });

  it('/executive for a view-only executive: no Admin, no portal switch, the brief says view only', async () => {
    server.use(...handlers('active', { role: 'viewer', portalRole: 'executive' }));
    boot('/executive');
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    const workspaceMenu = screen.getByRole('button', { name: /^Workspace:/ });
    expect(workspaceMenu).toHaveTextContent('Read only');
    expect(screen.getByText('Executive, view only')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Admin' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'View' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Executive brief' }));
    expect(await screen.findByRole('heading', { name: 'Where risk is concentrated' })).toBeInTheDocument();
    expect(screen.getByText(/View only\./)).toBeInTheDocument();
    expect(screen.getAllByText(/likelihood/i).length).toBeGreaterThan(0);
  });

  it('RiskView keeps Tasks & Comments collapsed by default and supports creating tasks and comments', async () => {
    boot(`/risks/${risks[1].id}`);
    expect(await screen.findByRole('heading', { name: 'New trade rules in the Netherlands could hold up goods at your 2 sites.' })).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: /^Tasks & Comments/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Mitigation tasks and comments' })).not.toBeInTheDocument();

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const collab = await screen.findByRole('region', { name: 'Mitigation tasks and comments' });

    await userEvent.type(within(collab).getByLabelText('New task'), 'Audit dual-use export permits');
    await userEvent.click(within(collab).getByRole('button', { name: 'Add task' }));
    expect(await within(collab).findByText('Audit dual-use export permits')).toBeInTheDocument();

    await userEvent.click(within(collab).getByRole('button', { name: /^Comments/ }));
    await userEvent.type(within(collab).getByLabelText('Comment'), 'Escalated to regional customs counsel.');
    await userEvent.click(within(collab).getByRole('button', { name: 'Post' }));
    expect(await within(collab).findByText('Escalated to regional customs counsel.')).toBeInTheDocument();
  });
});
