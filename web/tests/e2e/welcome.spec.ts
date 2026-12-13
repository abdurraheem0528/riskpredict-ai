// The public landing page (public/welcome/), a static page served as-is next to the app. It runs
// under the app's Content-Security-Policy, so the fixture fails it on any violation or error.
import { test, expect, shot } from './fixtures';

test.use({ signedIn: false });

test('landing page', async ({ page }, info) => {
  await page.goto('/welcome/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Supply chain risk, sized for companies that run on a spreadsheet.');
  // reduced motion: the hero shows its last frame, the risk card included
  await expect(page.locator('.story')).toHaveClass(/is-card/);
  await expect(page.locator('.risk-card')).toHaveCSS('opacity', '1');
  await expect(page.getByRole('link', { name: 'Start free' }).first()).toHaveAttribute('href', '/sign-up');
  // the font is our own copy, not a system fallback
  expect(await page.evaluate(() => document.fonts.check('16px "Instrument Sans"'))).toBe(true);
  await shot(page, 'welcome-0-hero', info.project.name);

  // industry tabs: a click shows its panel and hides the others
  await page.getByRole('tab', { name: 'Food and drink' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Food and drink' })).toBeVisible();
  await expect(page.locator('#pan-el')).toBeHidden();

  // the slider's arrows move it
  const slides = page.locator('.slides');
  await slides.scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect.poll(() => slides.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);

  // small screens: the menu opens the section links
  if (info.project.name === 'phone') {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByRole('button', { name: 'Menu' }).click();
    await expect(page.getByRole('navigation', { name: 'Page sections' }).getByRole('link', { name: 'How it works' })).toBeVisible();
    await page.keyboard.press('Escape');
  }

  // one picture per section (a full-page capture of a page this long stitches badly); the
  // sticky header would cover the top of each, so it stays at the top for these
  await page.addStyleTag({ content: '.top { position: static !important; }' });
  const parts = page.locator('main > section, body > footer');
  const n = await parts.count();
  for (let i = 0; i < n; i++) {
    await parts.nth(i).screenshot({ path: `${process.env.SHOT_DIR ?? 'screenshots'}/${info.project.name}/welcome-${String(i).padStart(2, '0')}.png`, animations: 'disabled' });
  }
});

test.describe('with motion', () => {
  test.use({ reducedMotion: 'no-preference' });
  test('hero story plays through to the risk card', async ({ page }) => {
    await page.goto('/welcome/');
    await expect(page.locator('.l2 .new')).toHaveText('RiskPredict already knows', { timeout: 20_000 });
    await expect(page.locator('.story')).toHaveClass(/is-card/);
    // the source list is doubled for a seamless loop, the copy hidden from screen readers
    await expect(page.locator('.marquee-track li[aria-hidden="true"]')).toHaveCount(19);
  });
});
