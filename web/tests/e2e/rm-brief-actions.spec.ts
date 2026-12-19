import { readFile } from 'node:fs/promises';
import { http, HttpResponse } from 'msw';
import { expect, openBriefing, shot, test } from './fixtures';
import { alerts } from '../fixtures/data';

test.use({ colorScheme: 'dark', viewport: { width: 1360, height: 900 } });

test.beforeEach(({ network }) => {
  const maps = 'https://tiles.openfreemap.org';
  network.use(
    http.get(`${maps}/planet`, () => HttpResponse.json({ tilejson: '3.0.0', tiles: [`${maps}/fixture/{z}/{x}/{y}.pbf`], minzoom: 3, maxzoom: 14 })),
    http.get(`${maps}/fixture/:z/:x/:y`, () => new HttpResponse(new Uint8Array(), { headers: { 'Content-Type': 'application/x-protobuf' } })),
  );
});

test('the manager can check from the real menu which alerts are unread', async ({ page }, info) => {
  await page.goto('/dashboard');
  const button = page.getByRole('button', { name: /Account, .* unread alerts/ });
  await expect(button.locator('.rm-alert-count')).toHaveText(String(alerts.length));
  await button.click();
  const menu = page.getByRole('menu', { name: 'Account' });
  await expect(menu.getByText(alerts[0].title, { exact: true })).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Mark all read' })).toBeVisible();
  await shot(page, 'rm-account-alerts', info.project.name);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('the export chooser saves a genuine CSV; copy confirms in the toast', async ({ context, page }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/dashboard');
  await openBriefing(page);
  await page.getByRole('button', { name: 'Export brief' }).click();
  const exportDialog = page.getByRole('dialog', { name: 'Export brief' });
  await expect(exportDialog.getByRole('radio', { name: /PDF/ })).toBeChecked();
  await exportDialog.getByRole('radio', { name: /CSV/ }).check();
  await shot(page, 'rm-export-chooser', info.project.name);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    exportDialog.getByRole('button', { name: 'Download', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^Kestrel Components risk brief .*\.csv$/);
  const data = await readFile((await download.path())!, 'utf8');
  expect(data).toContain('"Risk","Place","Score out of 100"');
  expect(data).toContain('Bab el-Mandeb');
  await expect(exportDialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Copy a link to this page' }).click();
  await expect(page.getByText('Link copied', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
});
