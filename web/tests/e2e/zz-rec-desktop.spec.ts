// Throwaway: a recording of the opening motion and the Executive brief (branch tmp/pr42-screens only).
import { test } from './fixtures';

test.use({ reducedMotion: 'no-preference', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, video: { mode: 'on', size: { width: 1280, height: 800 } } });
test('rec-desktop', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('/');
  await page.waitForTimeout(9000);
  await page.getByRole('button', { name: 'Executive', exact: true }).click();
  await page.waitForTimeout(7000);
});
