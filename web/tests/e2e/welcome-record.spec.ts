// Throwaway: a scroll recording of the landing page with motion on.
import { test } from '@playwright/test';

test.use({ reducedMotion: 'no-preference', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, video: { mode: 'on', size: { width: 1280, height: 800 } } });

test('rec-landing', async ({ page }) => {
  await page.goto('/welcome/');
  await page.waitForTimeout(11000);
  const glide = async (px: number) => {
    for (let i = 0; i < px / 40; i++) { await page.mouse.wheel(0, 40); await page.waitForTimeout(28); }
  };
  await glide(900); await page.waitForTimeout(1500);
  await glide(900); await page.waitForTimeout(2200);
  await glide(1000); await page.waitForTimeout(1200);
  await glide(1000); await page.waitForTimeout(1200);
  await glide(900); await page.mouse.move(640, 500); await page.waitForTimeout(1200);
  await page.mouse.move(250, 500); await page.waitForTimeout(1200);
  await glide(900); await page.waitForTimeout(800);
  await page.getByRole('tab', { name: 'Clothing and textiles' }).click(); await page.waitForTimeout(1500);
  await glide(800); await page.waitForTimeout(600);
  await page.getByRole('button', { name: 'Next' }).click(); await page.waitForTimeout(900);
  await page.getByRole('button', { name: 'Next' }).click(); await page.waitForTimeout(1200);
  await glide(900); await page.waitForTimeout(800);
  await page.getByText('How is the score worked out?').click(); await page.waitForTimeout(1500);
  await glide(1600); await page.waitForTimeout(2000);
});
