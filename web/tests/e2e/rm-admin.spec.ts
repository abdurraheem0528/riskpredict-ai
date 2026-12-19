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
