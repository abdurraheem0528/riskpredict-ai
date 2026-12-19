import { http, HttpResponse } from 'msw';
import { test, expect, mapSettled, shot } from './fixtures';

test.use({ colorScheme: 'dark' });
test.beforeEach(({ network }) => {
  const maps = 'https://tiles.openfreemap.org';
  network.use(
    http.get(`${maps}/planet`, () => HttpResponse.json({ tilejson: '3.0.0', tiles: [`${maps}/fixture/{z}/{x}/{y}.pbf`], minzoom: 3, maxzoom: 14 })),
    http.get(`${maps}/fixture/:z/:x/:y`, () => new HttpResponse(new Uint8Array(), { headers: { 'Content-Type': 'application/x-protobuf' } })),
  );
});

test('the Jump palette opens an actual chokepoint detail and prefills a real scenario', async ({ page }, info) => {
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Ask or search' }).click();
  const palette = page.getByRole('dialog', { name: 'Jump to' });
  const input = palette.getByRole('combobox', { name: 'Search' });
  await expect(input).toBeFocused();
  await input.fill('Bab el');
  const place = palette.getByRole('option', { name: /Bab el-Mandeb Chokepoint/ });
  await expect(place).toBeVisible();
  await expect(place.locator('mark')).toHaveText('Bab el');
  await shot(page, 'rm-jump-places', info.project.name);
  await place.click();
  await expect(palette).toHaveCount(0);
  await expect(page).toHaveURL(/gate=bab_el_mandeb/);
  const details = page.getByRole('region', { name: 'Bab el-Mandeb' });
  await expect(details).toBeVisible();
  await expect(details.getByRole('link', { name: 'View risk', exact: true })).toHaveAttribute('href', /^\/risks\//);
  await mapSettled(page);
  await shot(page, 'rm-map-strait-detail', info.project.name);
  await details.getByRole('button', { name: 'Close map details' }).click();
  await expect(details).toHaveCount(0);
  await expect(page).not.toHaveURL(/gate=/);

  await page.getByRole('button', { name: 'Ask or search' }).click();
  await input.fill('Bab el');
  await palette.getByRole('option', { name: /Run a what-if for Bab el-Mandeb/ }).click();
  await expect(page).toHaveURL(/\/scenarios\?gate=bab_el_mandeb/);
  await expect(page.getByRole('heading', { name: 'Bab el-Mandeb closes' })).toBeVisible();
});

test.describe('a new workspace', () => {
  test.use({ state: 'new' });
  test('shows the true setup steps and opens Sources from its call to action', async ({ page }, info) => {
    await page.goto('/dashboard');
    const setup = page.getByRole('region', { name: 'Set up your workspace' });
    await expect(setup.getByRole('heading', { name: 'Nothing on this map is yours yet' })).toBeVisible();
    const steps = setup.getByRole('list').getByRole('listitem');
    await expect(steps).toHaveCount(3);
    await expect(steps.first()).toHaveAttribute('aria-current', 'step');
    await expect(steps.first()).toContainText('Connect a source');
    await expect(steps.nth(1)).toContainText('Check how we read it');
    await expect(steps.last()).toContainText('See your map');
    await shot(page, 'rm-new-workspace', info.project.name);
    await setup.getByRole('button', { name: 'Connect a source' }).click();
    await expect(page).toHaveURL(/\/connect$/);
    const content = page.locator('#hx-main');
    await expect(content.getByRole('heading', { name: 'Sources', exact: true })).toBeVisible();
    await expect(content.getByRole('heading', { name: 'Connect a source', exact: true })).toBeVisible();
  });
});
