import { http, HttpResponse } from 'msw';
import { API, entities, risks, summary } from '../fixtures/data';
import { expect, test } from './fixtures';

test.use({ viewport: { width: 1024, height: 640 } });

test('severity and status counts use the risk rows in the list', async ({ page, network }) => {
  const names = ['Andes Copper', 'Bajio Enclosures', 'Formosa Microcircuits'];
  const items = risks.slice(0, 3).map((risk, i) => ({ ...risk, score: 21, entity: { ...risk.entity, name: names[i] } }));
  network.use(
    http.get(`${API}/v1/risks/summary`, () => HttpResponse.json({ ...summary, story_count: 3, open_count: 15, by_status: { ...summary.by_status, open: 15 } })),
    http.get(`${API}/v1/risks`, () => HttpResponse.json({ items, next_cursor: null })),
  );

  await page.goto('/risks');
  const panel = page.getByRole('complementary', { name: 'Risks' });
  await expect(panel.getByText('3 open risks · highest first')).toBeVisible();
  await expect(panel.getByLabel('Risk list').getByRole('link')).toHaveCount(3);
  const filters = panel.getByRole('button', { name: /^Filters/ });
  const menu = panel.getByRole('dialog', { name: 'Filters' });
  await filters.click();
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Low 3' })).toBeVisible();
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Open 3' })).toBeVisible();

  await page.keyboard.press('Escape');
  await panel.getByRole('searchbox', { name: 'Search risks' }).fill('Andes Copper');
  await expect(panel.getByLabel('Risk list').getByRole('link')).toHaveCount(1);
  await filters.click();
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Low 1' })).toBeVisible();
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Open 1' })).toBeVisible();
});

test('global search holds earlier entities out of the next query while it loads', async ({ page, network }) => {
  const matching = entities.filter((entity) => entity.name.includes('Formosa'));
  const requests: string[] = [];
  let finishEmptySearch!: () => void;
  const emptySearchPending = new Promise<void>((resolve) => { finishEmptySearch = resolve; });
  network.use(http.get(`${API}/v1/entities`, async ({ request }) => {
    const query = new URL(request.url).searchParams.get('q') ?? '';
    requests.push(query);
    if (query === 'zzzzz') await emptySearchPending;
    return HttpResponse.json({ items: query === 'Formosa' ? matching : query ? [] : entities, next_cursor: null });
  }));

  try {
    await page.goto('/executive');
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+k');
    const dialog = page.getByRole('dialog', { name: 'Jump to' });
    const input = dialog.getByRole('combobox', { name: 'Search' });
    await input.fill('Formosa');
    await expect(dialog.getByText('Your entities')).toBeVisible();
    await expect(dialog.getByRole('option', { name: /^Formosa Microcircuits/ })).toBeVisible();

    await input.fill('zzzzz');
    await expect.poll(() => requests).toContain('zzzzz');
    await expect(dialog.getByText('Searching…', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Your entities')).toHaveCount(0);
    await expect(dialog.getByRole('option')).toHaveCount(0);
    finishEmptySearch();
    await expect(dialog.getByText('Nothing matches “zzzzz”.')).toBeVisible();
    await expect(dialog.getByRole('option')).toHaveCount(0);
  } finally {
    finishEmptySearch();
  }
});
