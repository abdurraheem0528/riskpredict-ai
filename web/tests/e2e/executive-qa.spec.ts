import { http, HttpResponse } from 'msw';
import { API, iso, risks, user, workspace } from '../fixtures/data';
import { expect, test } from './fixtures';

test.use({ viewport: { width: 1024, height: 640 } });

test('the full Today annotation fits at each forecast horizon', async ({ page, network }) => {
  network.use(
    http.get(`${API}/v1/me`, () => HttpResponse.json({
      user,
      memberships: [{ workspace: { ...workspace, created_at: iso(10 * 86_400_000) }, role: 'owner' }],
    })),
    http.get(`${API}/v1/risks`, () => HttpResponse.json({ items: [{ ...risks[0], score: 21 }], next_cursor: null })),
  );
  await page.goto('/executive?panel=brief&tab=forecast');
  const chart = page.getByRole('region', { name: 'Risk score and forecast' });
  for (const months of [3, 6, 12]) {
    await chart.getByRole('radiogroup', { name: 'Forecast' }).getByRole('radio', { name: `${months} months`, exact: true }).click();
    const today = chart.locator('.chart .a1');
    await expect(today).toHaveText('21 today');
    const bounds = await today.evaluate((label) => {
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      const plot = label.closest('.chart')!.getBoundingClientRect();
      return { leftInset: text.left - plot.left, rightInset: plot.right - text.right };
    });
    expect(bounds.leftInset).toBeGreaterThanOrEqual(-1);
    expect(bounds.rightInset).toBeGreaterThanOrEqual(-1);
    await expect(page.getByRole('row', { name: /^Today/ })).toContainText('21');
  }
});

test('sample decision values and browser storage are disclosed where decisions are made', async ({ page }) => {
  const guidance = /Exposure reductions, owners, due dates, and past success rates are sample values\. Decisions are saved in this browser\./;
  await page.goto('/executive');
  const overview = page.getByRole('region', { name: /decisions waiting$/ });
  await expect(overview.getByText(guidance)).toBeVisible();
  await expect(overview.getByRole('button', { name: 'Accept' })).toBeVisible();

  await page.goto('/executive?panel=brief&tab=recommendations');
  const recommendations = page.getByRole('region', { name: 'What the AI suggests' });
  await expect(recommendations.getByText(guidance)).toBeVisible();
  await expect(recommendations.getByRole('button', { name: 'Accept' }).first()).toBeVisible();
});
