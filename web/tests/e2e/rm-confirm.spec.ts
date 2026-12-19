import { http, HttpResponse } from 'msw';
import { test, expect, shot } from './fixtures';
import { PENDING, preview } from '../fixtures/data';

test('RM Confirm uses the real preview, with one responsive confirmation action', async ({ page, network }, info) => {
  // This flow needs the local country outlines and mapped rows, not the street-level
  // tile server. Keep browser/API assertions intact when the public provider is down.
  network.use(
    http.get('https://tiles.openfreemap.org/planet', () => HttpResponse.json({
      tilejson: '3.0.0', tiles: ['http://localhost:4173/map/rm-confirm-test/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14,
    })),
    http.get('http://localhost:4173/map/rm-confirm-test/:z/:x/:y.pbf', () => HttpResponse.arrayBuffer(new ArrayBuffer(0))),
  );
  await page.goto(`/sources/${PENDING}/confirm`);
  const form = page.getByRole('complementary', { name: 'Check how we read your sheet' });
  const panel = page.getByRole('region', { name: 'What happens when you confirm' });
  await expect(form.getByRole('heading', { name: 'Check how we read your sheet' })).toBeVisible();
  await expect(form.getByRole('combobox', { name: 'Read Buyer as' })).toHaveValue('ignore');
  await expect(form.getByText('Needs you', { exact: true })).toBeVisible();
  await expect(panel.getByText(/suppliers from 42 rows/)).toBeVisible();
  await expect(panel.getByRole('img', { name: /Map preview of \d+ placed rows/ })).toBeVisible();
  await expect(panel.getByRole('list', { name: 'Rows placed' }).getByRole('listitem')).toHaveCount(3);
  const more = panel.getByRole('button', { name: /more suppliers/ });
  await more.click();
  await expect(more.or(panel.getByRole('button', { name: 'Show fewer rows' }))).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByRole('list', { name: 'Rows placed' }).getByRole('listitem')).toHaveCount(preview.entities.features.length);
  await expect(page.getByRole('button', { name: 'Start monitoring' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Start monitoring' })).toBeEnabled();

  const width = page.viewportSize()!.width;
  const formBox = await form.boundingBox();
  const panelBox = await panel.boundingBox();
  expect(formBox).not.toBeNull();
  expect(panelBox).not.toBeNull();
  if (width <= 760) {
    const stage = await page.locator('.rm-confirm-stage').boundingBox();
    expect(stage!.y + stage!.height).toBeCloseTo(page.viewportSize()!.height, 0);
  }
  if (width > 1050) {
    expect(panelBox!.x).toBeGreaterThan(formBox!.x + formBox!.width);
    expect(panelBox!.width).toBe(400);
  } else {
    expect(panelBox!.x).toBeCloseTo(formBox!.x, 0);
    expect(panelBox!.y).toBeGreaterThan(formBox!.y + formBox!.height);
  }
  await panel.getByRole('button', { name: 'Show fewer rows' }).click();
  await page.locator('.rm-confirm-stage').evaluate((el) => { el.scrollTop = 0; });
  await shot(page, 'rm-source-confirmation', info.project.name);
});
