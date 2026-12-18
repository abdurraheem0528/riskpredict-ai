// Temporary: screenshots of the Risk manager screens for a side-by-side with the design boards.
// Lives only on the ci/shots-rm branch; never merged.
import { test, mapSettled, openBriefing } from '../e2e/fixtures';

async function snap(page: import('@playwright/test').Page, name: string, project: string) {
  await page.screenshot({ path: `shots/${project}/${name}.png`, animations: 'disabled' });
}

const screens: [string, string, boolean][] = [
  ['1-map-home', '/dashboard', true],
  ['3-risks', '/register', false],
  ['4-scenarios', '/scenarios', true],
  ['5-sources', '/connect', false],
  ['6-compliance', '/compliance', false],
  ['7-admin', '/admin', false],
];

for (const [name, path, map] of screens) {
  test(name, async ({ page }, info) => {
    await page.goto(path);
    if (map) await mapSettled(page).catch(() => {});
    await page.waitForTimeout(1500);
    await snap(page, name, info.project.name);
  });
}

test('2-map-home-briefing', async ({ page }, info) => {
  await page.goto('/dashboard');
  await openBriefing(page).catch(() => {});
  await mapSettled(page).catch(() => {});
  await page.waitForTimeout(1500);
  await snap(page, '2-map-home-briefing', info.project.name);
});
