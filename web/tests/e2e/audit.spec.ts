import { readFile } from 'node:fs/promises';
import { http, HttpResponse } from 'msw';
import { expect, test } from './fixtures';
import { API } from '../fixtures/data';

test.use({ viewport: { width: 1024, height: 640 }, timezoneId: 'Asia/Karachi', isMobile: false, hasTouch: false });

test('shows matching UTC audit timestamps and filters and exports system events in both portals', async ({ page, network }) => {
  const items = [
    {
      id: 1, action: 'connection.activated', target_type: 'connection',
      actor_type: 'system', actor_name: null, actor_email: null, created_at: '2026-12-16T19:53:53.883583Z',
    },
    {
      id: 2, action: 'mapping.confirmed', target_type: 'mapping',
      actor_type: 'system', actor_name: null, actor_email: null, created_at: '2026-12-16T19:54:33.753073Z',
    },
    {
      id: 3, action: 'user.role_updated', target_type: 'user',
      actor_type: 'user', actor_name: 'Mira Okafor', actor_email: 'mira@example.test', created_at: '2026-12-16T20:00:00Z',
    },
  ];
  network.use(
    http.get(`${API}/v1/admin/audit-logs`, () => HttpResponse.json({ items })),
    http.get(`${API}/v1/compliance/audit-logs`, () => HttpResponse.json({ items })),
  );

  for (const portal of ['compliance', 'admin'] as const) {
    await page.goto(`/${portal}`);
    if (portal === 'compliance') {
      await page.getByRole('tab', { name: 'Audit trail', exact: true }).click();
    } else {
      const activity = page.getByRole('table', { name: 'Recent admin activity' });
      await expect(activity.getByRole('columnheader', { name: 'Timestamp (UTC)' })).toBeVisible();
      await expect(activity.getByRole('cell', { name: '16 Dec 2026, 19:53:53', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Open audit', exact: true }).click();
    }
    await expect(page.getByRole('columnheader', { name: 'Timestamp (UTC)' })).toBeVisible();
    const userRow = page.getByRole('row', { name: /user\.role_updated/ });
    await expect(userRow).toBeVisible();
    await page.getByLabel(portal === 'compliance' ? 'Search the audit trail' : 'Search audit events').fill('System');
    await expect(userRow).toHaveCount(0);
    for (const [action, timestamp] of [
      ['connection.activated', '16 Dec 2026, 19:53:53'],
      ['mapping.confirmed', '16 Dec 2026, 19:54:33'],
    ]) {
      const row = page.getByRole('row').filter({ hasText: action });
      await expect(row.getByRole('cell', { name: timestamp, exact: true })).toBeVisible();
      await expect(row.getByRole('cell', { name: 'System', exact: true })).toBeVisible();
    }

    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
    const csv = await readFile(await (await downloaded).path(), 'utf8');
    expect(csv).toContain('2026-12-16T19:53:53.883583Z');
    expect(csv).toContain('2026-12-16T19:54:33.753073Z');
    expect(csv).toContain('System');
    expect(csv).not.toContain('user.role_updated');
  }
});
