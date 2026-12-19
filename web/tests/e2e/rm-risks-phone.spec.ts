import { http, HttpResponse } from 'msw';
import { expect, test } from './fixtures';

test('phone risks uses real category counts and keeps risk actions above navigation', async ({ page, network }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // The layout does not depend on the third-party street tile provider.
  network.use(
    http.get('https://tiles.openfreemap.org/planet', () => HttpResponse.json({
      tilejson: '3.0.0', minzoom: 3, maxzoom: 14, tiles: ['https://tiles.openfreemap.org/rm-fixture/{z}/{x}/{y}.pbf'],
    })),
    http.get('https://tiles.openfreemap.org/rm-fixture/:z/:x/:y.pbf', () =>
      new HttpResponse(new Uint8Array(), { headers: { 'Content-Type': 'application/x-protobuf' } })),
  );
  await page.goto('/risks');
  const list = page.getByRole('complementary', { name: 'Risks' });
  const chips = list.getByRole('group', { name: 'Risk categories' });
  const all = chips.getByRole('button', { name: 'All 18' });
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  const shipping = chips.getByRole('button', { name: /Shipping/ });
  await shipping.click();
  await expect(shipping).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/category=logistics/);
  await all.click();
  await expect(page).toHaveURL(/\/register$/);
  const risk = list.getByRole('link', { name: /New trade rules in the Netherlands/ });
  await risk.click();
  const detail = page.getByRole('complementary', { name: /^Risk:/ });
  const action = detail.getByRole('button', { name: 'Run what-if' });
  const tabbar = page.locator('.tabbar');
  await expect(action).toBeVisible();
  await expect(tabbar).toBeVisible();
  await expect.poll(async () => {
    const [a, t] = await Promise.all([action.boundingBox(), tabbar.boundingBox()]);
    return a && t ? a.y + a.height - t.y : Infinity;
  }).toBeLessThanOrEqual(0);
  const tasks = detail.getByRole('button', { name: 'Tasks & Comments' });
  await tasks.click();
  await expect(tasks).toHaveAttribute('aria-expanded', 'true');
  await expect(detail.getByRole('region', { name: 'Mitigation tasks and comments' })).toBeVisible();
  await expect(action).toBeVisible();
  await detail.getByRole('link', { name: 'Risks' }).click();
  await expect(list).toBeVisible();
});
