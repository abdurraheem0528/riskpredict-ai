// Throwaway: a recording of the opening motion and the Executive brief for review (branch tmp/pr42-screens only).
import { test } from './fixtures';

test.describe('desktop recording', () => {
  test.use({ reducedMotion: 'no-preference', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, video: { mode: 'on', size: { width: 1280, height: 800 } } });
  test('rec-desktop', async ({ page }) => {
    test.setTimeout(150_000);
    await page.goto('/');
    await page.waitForTimeout(9000);
    await page.getByRole('button', { name: 'Executive', exact: true }).click();
    await page.waitForTimeout(7000);
  });
});

test.describe('phone recording', () => {
  test.use({ reducedMotion: 'no-preference', viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, video: { mode: 'on', size: { width: 390, height: 844 } } });
  test('rec-phone', async ({ page }) => {
    test.setTimeout(150_000);
    await page.goto('/');
    await page.waitForTimeout(9000);
    await page.goto('/executive');
    await page.waitForTimeout(7000);
  });
});
