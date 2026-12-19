import { http, HttpResponse } from 'msw';
import { API, health } from '../fixtures/data';
import { expect, test } from './fixtures';

test('Risk manager Admin keeps overview, audit, and role changes usable', async ({ page }) => {
  await page.goto('/admin');
  const admin = page.getByRole('main', { name: 'Admin' });
  const tabs = admin.getByRole('navigation', { name: 'Admin sections' });
  await expect(admin.getByRole('heading', { name: 'Overview and system health' })).toBeVisible();
  await expect(admin.getByRole('link', { name: 'Manage data sources' })).toHaveAttribute('href', '/connect');
  await admin.getByRole('button', { name: 'Open audit' }).click();
  await expect(admin.getByRole('heading', { name: 'Audit trail' })).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Export CSV' })).toBeVisible();
  await tabs.getByRole('button', { name: 'Users', exact: true }).click();
  const row = admin.getByRole('row').filter({ hasText: 'nina.patel@kestrel.test' });
  await row.getByRole('button', { name: /^Actions for / }).click();
  await row.getByRole('menuitem', { name: 'Change role' }).click();
  const dialog = page.getByRole('dialog', { name: /Change role for/ });
  const save = dialog.getByRole('button', { name: 'Save role change' });
  await expect(save).toBeDisabled();
  await dialog.getByLabel(/Audit reason/i).fill('Updated permission as agreed at the review.');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('User role updated and recorded in audit trail.')).toBeVisible();
  expect(await admin.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('Admin and header count the same feeds reporting at last check', async ({ page, network }) => {
  network.use(
    http.get(`${API}/v1/admin/overview`, () => HttpResponse.json({
      users_count: 2,
      feeds_ok: 6,
      feeds_total: 10,
      open_risks: 0,
      audit_events_24h: 0,
    })),
    http.get(`${API}/v1/feeds/health`, () => HttpResponse.json({
      ...health,
      sources: health.sources.map((source, index) => index === 0 ? { ...source, status: 'partial' } : source),
    })),
  );
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.goto('/admin');

  const ingestion = page.getByRole('region', { name: 'Data ingestion and feeds' });
  await expect(ingestion.getByText('Feeds reporting at last check', { exact: true })).toBeVisible();
  await expect(ingestion.getByText('9 of 10', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Data feeds: 9 of 10 feeds' }).click();
  const details = page.getByRole('dialog', { name: 'Data feeds' });
  await expect(details.getByText('9 of 10 feeds reporting at last check')).toBeVisible();
  await expect(details.getByText(/Partial update/)).toBeVisible();
  await expect(details.getByText(/No new records/).first()).toBeVisible();
});

test('notification templates keep unsaved drafts when changing channels', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.goto('/admin');
  const alerts = page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Alerts', exact: true });
  await alerts.click();

  const templates = page.getByRole('region', { name: 'Notification templates' });
  const inApp = templates.getByRole('tab', { name: 'In-App' });
  const email = templates.getByRole('tab', { name: 'Email' });
  const body = templates.getByRole('textbox', { name: /Message body/ });
  const unsaved = templates.getByRole('status').filter({ hasText: 'Unsaved changes' });
  const inAppBody = 'Please review {{risk_name}}.';
  const emailBody = 'Email draft for {{user_name}}.';

  await inApp.click();
  await body.fill(inAppBody);
  await email.click();
  await expect(body).toHaveValue(/requires attention/);
  await body.fill(emailBody);
  await inApp.click();
  await expect(body).toHaveValue(inAppBody);
  await expect(unsaved).toBeVisible();
  await templates.getByRole('button', { name: 'Save template' }).click();
  await expect(unsaved).toHaveCount(0);

  await email.click();
  await expect(body).toHaveValue(emailBody);
  await expect(unsaved).toBeVisible();
  await page.reload();
  await alerts.click();
  await inApp.click();
  await expect(body).toHaveValue(inAppBody);
  await expect(unsaved).toHaveCount(0);
});
