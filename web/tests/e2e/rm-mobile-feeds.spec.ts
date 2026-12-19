import { http, HttpResponse } from 'msw';
import { expect, shot, test } from './fixtures';
import { API, health } from '../fixtures/data';
import { feedName } from '../../src/lib/format';

test.use({ colorScheme: 'dark' });
test.beforeEach(({ network }) => {
  const maps = 'https://tiles.openfreemap.org';
  network.use(
    http.get(`${maps}/planet`, () => HttpResponse.json({ tilejson: '3.0.0', tiles: [`${maps}/fixture/{z}/{x}/{y}.pbf`], minzoom: 3, maxzoom: 14 })),
    http.get(`${maps}/fixture/:z/:x/:y`, () => new HttpResponse(new Uint8Array(), { headers: { 'Content-Type': 'application/x-protobuf' } })),
  );
});

test('the feeds capsule opens the real feed status without navigating away from the map', async ({ page }, info) => {
  await page.goto('/dashboard');
  const chip = page.getByRole('button', { name: /^Data feeds:/ });
  await chip.click();
  const feeds = page.getByRole('dialog', { name: 'Data feeds' });
  await expect(feeds.getByRole('heading', { name: 'Data feeds' })).toBeVisible();
  await expect(page).toHaveURL(/\/dashboard$/);
  const down = health.sources.find((source) => source.status === 'throttled')!;
  const list = feeds.getByRole('list', { name: 'Feed updates' });
  await expect(list.getByRole('listitem').first()).toContainText(feedName(down.source));
  await expect(list.getByRole('listitem').first()).toContainText('Rate limited');
  await expect(list.getByRole('listitem').first()).toContainText('Last successful update');
  await shot(page, 'rm-feed-popup', info.project.name);
  await page.keyboard.press('Escape');
  await expect(feeds).toHaveCount(0);
  await expect(chip).toBeFocused();
  await chip.click();
  await feeds.getByRole('link', { name: 'Workspace sources' }).click();
  await expect(page).toHaveURL(/\/connect$/);
});

test('the sources popup labels an unstarted feed list honestly', async ({ page, network }) => {
  network.use(http.get(`${API}/v1/feeds/health`, () => HttpResponse.json({ ...health, sources: [] })));
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Data feeds: No feeds yet' }).click();
  const popup = page.getByRole('dialog', { name: 'Data feeds' });
  await expect(popup.getByText('No feeds have run yet')).toBeVisible();
  await expect(popup.getByRole('list', { name: 'Feed updates' })).toHaveCount(0);
});

test('phone More opens a bottom sheet, exposes account and stops background actions', async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/dashboard');
  const trigger = page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More', exact: true });
  await trigger.click();
  const sheet = page.getByRole('dialog', { name: 'More' });
  await expect(sheet.getByRole('heading', { name: 'More' })).toBeVisible();
  expect(await sheet.evaluate((el) => el.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(810);
  await expect(page.locator('.hmain')).toHaveAttribute('inert', '');
  await expect(sheet.getByRole('link', { name: 'Sources' })).toBeVisible();
  await expect(sheet.getByRole('link', { name: 'Compliance' })).toBeVisible();
  await expect(sheet.getByRole('link', { name: 'Admin' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Switch to Executive view' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(sheet.getByText('Dark', { exact: true })).toBeVisible();
  await shot(page, 'rm-more-phone', info.project.name);
  await sheet.getByRole('button', { name: /^Account/ }).click();
  await expect(sheet.getByRole('menu', { name: 'Account' }).getByRole('menuitem', { name: /Two-factor auth/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet.getByRole('menu', { name: 'Account' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await sheet.getByRole('link', { name: 'Sources' }).click();
  await expect(page).toHaveURL(/\/connect$/);
  await expect(sheet).toHaveCount(0);
});
