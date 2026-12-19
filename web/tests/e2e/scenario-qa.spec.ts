import { expect, test } from './fixtures';
import { http, HttpResponse } from 'msw';
import { API, disruptions, entities, scenarioFor, sourceActive } from '../fixtures/data';

test.use({ viewport: { width: 1024, height: 640 }, isMobile: false, hasTouch: false });

test('a saved closure restores the picker, slider, globe and rerun inputs', async ({ page, network }) => {
  const saved = scenarioFor('Bab el-Mandeb closes', {
    shocks: [{ type: 'event', category: 'logistics', severity: 0.8, chokepoints: ['bab_el_mandeb'], label: 'Bab el-Mandeb closes' }],
  });
  let releaseSources!: () => void;
  const sourcesReady = new Promise<void>((resolve) => { releaseSources = resolve; });
  const suezFirst = { ...disruptions, features: [disruptions.features[1], disruptions.features[0], ...disruptions.features.slice(2)] };
  let rerun: { name: string; inputs: typeof saved.inputs } | undefined;

  network.use(
    http.get(`${API}/v1/sources`, async () => {
      await sourcesReady;
      return HttpResponse.json({ items: [sourceActive] });
    }),
    http.get(`${API}/v1/map/disruptions`, () => HttpResponse.json(suezFirst)),
    http.get(`${API}/v1/scenarios`, () => HttpResponse.json({ items: [saved] })),
    http.get(`${API}/v1/scenarios/${saved.id}`, () => HttpResponse.json(saved)),
    http.post(`${API}/v1/scenarios`, async ({ request }) => {
      rerun = (await request.json()) as typeof rerun;
      return HttpResponse.json({ ...saved, id: '7d1f3c2a-0000-4000-8000-0000000005c2' }, { status: 201 });
    }),
  );
  // Record the actual projected marker drawn on the Executive globe.
  await page.addInitScript(() => {
    const arc = CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc = function (x, y, radius, ...rest) {
      if (radius === 0.032 && this.canvas.classList.contains('ed-globe')) this.canvas.dataset.markerX = x.toFixed(5);
      arc.call(this, x, y, radius, ...rest);
    };
  });

  await page.goto(`/scenarios?id=${saved.id}&view=executive`);
  const main = page.getByRole('navigation', { name: 'Main' });
  try {
    await expect(page.getByText('Loading scenarios…', { exact: true })).toBeVisible();
    await expect(main.getByRole('link', { name: 'Scenarios' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText('Unlocks after your first source')).toHaveCount(0);
  } finally {
    releaseSources();
  }

  const picker = page.getByLabel('Choke point', { exact: true });
  const severity = page.getByRole('slider', { name: 'How severe' });
  const savedResult = page.getByText('Risk index', { exact: true });
  const markerX = (Math.cos(12.58 * Math.PI / 180) * Math.sin(-12 * Math.PI / 180)).toFixed(5);
  const checkSaved = async () => {
    await expect(picker).toHaveValue('bab_el_mandeb', { timeout: 30_000 });
    await expect(severity).toHaveValue('80');
    await expect(savedResult).toBeVisible();
    await expect(page.locator('.ed-globe')).toHaveAttribute('data-marker-x', markerX, { timeout: 30_000 });
  };
  await test.step('Open the saved link directly', checkSaved);
  await test.step('Restore the saved run on reload', async () => {
    await page.reload();
    await checkSaved();
  });

  await main.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(page).toHaveURL(/\/executive$/);
  await main.getByRole('link', { name: 'Scenarios', exact: true }).click();
  await page.getByRole('button', { name: /Bab el-Mandeb closes/ }).click();
  await checkSaved();

  await severity.press('ArrowLeft');
  await severity.press('ArrowLeft');
  await expect(severity).toHaveValue('60');
  await expect(savedResult).toHaveCount(0);
  await page.getByRole('button', { name: /Bab el-Mandeb closes/ }).click();
  await checkSaved();

  await picker.selectOption('suez');
  await expect(savedResult).toHaveCount(0);
  await page.getByRole('button', { name: /Bab el-Mandeb closes/ }).click();
  await checkSaved();

  await page.getByRole('button', { name: 'Run again', exact: true }).click();
  await expect(page).toHaveURL(/id=.*5c2/);
  expect(rerun).toMatchObject({ name: saved.name, inputs: saved.inputs });
});

test('the sanctions picker finds companies beyond the first page and leaves out routes', async ({ page, network }) => {
  const supplier = entities.find((e) => e.kind === 'supplier')!;
  const route = { ...entities.find((e) => e.kind === 'route')!, name: 'Andes Copper to Rotterdam' };
  const customer = { ...supplier, id: '7d1f3c2a-0000-4000-8000-0000000005c3', name: 'Example Customer', kind: 'customer' };
  const formerTarget = { ...supplier, id: '7d1f3c2a-0000-4000-8000-0000000005c4', name: 'Saved Supplier' };
  const saved = scenarioFor('Saved Supplier is sanctioned', {
    shocks: [{ type: 'sanction', entity_id: formerTarget.id }],
  });
  network.use(
    http.get(`${API}/v1/entities`, ({ request }) => {
      const kind = new URL(request.url).searchParams.get('kind');
      if (kind === 'supplier') return HttpResponse.json({ items: [supplier], next_cursor: 'more-suppliers' });
      if (kind === 'customer') return HttpResponse.json({ items: [customer] });
      return HttpResponse.json({ items: [route], next_cursor: 'more-entities' });
    }),
    http.get(`${API}/v1/entities/${formerTarget.id}`, () => HttpResponse.json({ ...formerTarget, risks: [] })),
    http.get(`${API}/v1/scenarios/${saved.id}`, () => HttpResponse.json(saved)),
  );

  await page.goto('/scenarios?view=executive');
  await page.getByLabel('Event', { exact: true }).selectOption('sanction');
  const picker = page.getByLabel('Entity', { exact: true });
  await expect(picker.locator('option')).toHaveText([supplier.name, customer.name]);
  await picker.selectOption(customer.id);
  await expect(page.getByRole('heading', { name: 'Example Customer is sanctioned' })).toBeVisible();

  await page.goto(`/scenarios?id=${saved.id}&view=executive`);
  await expect(picker).toHaveValue(formerTarget.id, { timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Run again', exact: true })).toBeEnabled();
});
