import { http, HttpResponse } from 'msw';
import { test, expect, openBriefing } from './fixtures';
import { API } from '../fixtures/data';

test('a late feed stays in view without intercepting a real Assistant Send tap', async ({ page, network }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  network.use(
    http.get('https://tiles.openfreemap.org/planet', () => HttpResponse.json({
      tilejson: '3.0.0', minzoom: 3, maxzoom: 14, tiles: ['https://tiles.openfreemap.org/rm-notice-fixture/{z}/{x}/{y}.pbf'],
    })),
    http.get('https://tiles.openfreemap.org/rm-notice-fixture/:z/:x/:y.pbf', () => new HttpResponse(new Uint8Array(), {
      headers: { 'Content-Type': 'application/x-protobuf' },
    })),
  );
  const messages: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url() === `${API}/v1/assistant/messages`) messages.push(request.postDataJSON().text);
  });
  await page.goto('/dashboard');
  await openBriefing(page);
  const panel = page.getByRole('complementary', { name: 'Assistant' });
  const notice = page.getByRole('status').filter({ hasText: 'NewsData isn’t reporting.' });
  await expect(notice.getByRole('link', { name: 'View feeds' })).toBeVisible();
  const stage = page.locator('#hx-main');
  await expect.poll(async () => {
    const n = await notice.boundingBox(), s = await stage.boundingBox();
    return n && s ? n.y + n.height - s.y : Infinity;
  }).toBeLessThanOrEqual(0);
  const input = panel.getByRole('textbox', { name: 'Your question' });
  const question = 'What if Bab el-Mandeb closes for a month?';
  await input.click();
  await input.fill(question);
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(panel.getByRole('article', { name: 'What-if result' })).toBeVisible();
  expect(messages).toEqual([question]);
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'Dismiss feed notice' }).click();
  await expect(notice).toHaveCount(0);
  await expect(panel.getByRole('article', { name: 'What-if result' })).toBeVisible();
  expect(messages).toEqual([question]);
});
