// Throwaway: a recording of the opening motion and the Executive brief on a phone (branch tmp/pr42-screens only).
import { test } from './fixtures';

test.use({ reducedMotion: 'no-preference', viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, video: { mode: 'on', size: { width: 390, height: 844 } } });
test('rec-phone', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('/');
  await page.waitForTimeout(9000);
  await page.goto('/executive');
  await page.waitForTimeout(7000);
});
