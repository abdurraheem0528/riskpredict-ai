import { fileURLToPath } from 'node:url';
import { http, HttpResponse } from 'msw';
import type { Locator, Page } from '@playwright/test';
import { test, expect, mapSettled, noSheetScroll, sheetBodyHeight, shot, openBriefing } from './fixtures';
import { API, PENDING, WORST_HEADLINES, capeCase, connection, entities, hormuzCase, qbConnection, riskDetail, risks, worstCase } from '../fixtures/data';

/** Count actual rendered text lines, not padding or the old theme's line height; ensure no part is clipped. */
async function visibleTextLines(element: Locator) {
  const m = await element.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    const lines = Array.from(r.getClientRects()).filter((line) => line.width && line.height);
    const bounds = el.getBoundingClientRect();
    return {
      lines: new Set(lines.map((line) => Math.round(line.top))).size,
      fits: lines.every((line) => line.left >= bounds.left - 1 && line.right <= bounds.right + 1 && line.bottom <= bounds.bottom + 1),
    };
  });
  expect(m.fits, 'the complete text fits within its row').toBe(true);
  return m.lines;
}

/** Every advice step shows, and there is no toggle under them. */
async function allSteps(page: Page) {
  await expect(page.locator('.rsteps li')).toHaveCount(3);
  await expect(page.getByRole('button', { name: /^\d more steps?$/ })).toHaveCount(0);
}

/** The toggle under the advice steps: "1 more step" or "2 more steps", then "Fewer" once pressed. */
const stepsToggle = (page: Page) => page.locator('.rsteps ~ button.more');
const moreSteps = (n: number) => `${n} more ${n === 1 ? 'step' : 'steps'}`;

/**
 * Where the sheet has a fixed height, how many steps and news items show depends on how the text
 * wraps, which differs by a few px between machines (CI's Chromium sets some lines a little wider
 * than a local run). What holds whatever the page decided: at least one step and one news item
 * show, and steps held back wait behind the toggle under the last one shown, which says how many;
 * with none held back there is no toggle. Returns how many steps show and how many wait.
 */
async function heldBack(page: Page, total: number) {
  const shown = await page.locator('.rsteps li').count();
  expect(shown, 'advice steps shown').toBeGreaterThanOrEqual(1);
  expect(shown, 'advice steps shown').toBeLessThanOrEqual(total);
  expect(await page.locator('.rnews .ni').count(), 'news items shown').toBeGreaterThanOrEqual(1);
  const held = total - shown;
  const toggle = page.getByRole('button', { name: /^\d+ more steps?$/ });
  if (!held) {
    await expect(toggle).toHaveCount(0);
  } else {
    await expect(toggle).toHaveText(moreSteps(held));
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  }
  return { shown, held };
}

/** Pressed, the toggle shows every step and says so. */
async function showAllSteps(page: Page, total: number) {
  await stepsToggle(page).click();
  await expect(page.locator('.rsteps li')).toHaveCount(total);
  await expect(stepsToggle(page)).toHaveText('Fewer');
  await expect(stepsToggle(page)).toHaveAttribute('aria-expanded', 'true');
}

/** A fixed sheet may hold back later advice; every real step remains reachable and the sheet can return to its fitted state. */
async function fittedAdvice(page: Page, advice: string) {
  const steps = advice.split('\n');
  const { held, shown } = await heldBack(page, steps.length);
  if (held) await showAllSteps(page, steps.length);
  await expect(page.locator('.rsteps li')).toHaveText(steps);
  if (held) {
    await stepsToggle(page).click();
    await expect(page.locator('.rsteps li')).toHaveCount(shown);
    await expect(stepsToggle(page)).toHaveAttribute('aria-expanded', 'false');
  }
}

/** A news item's headline link, by its whole headline. */
const headline = (page: Page, text: string) => page.getByRole('link', { name: `${text} (opens the source)` });

/** Window heights at 1360 wide: the projects' 900, one between, and the owner's 776 (a 596 px sheet body). */
const WINDOWS = [900, 860, 776] as const;

/**
 * What the risk page's fit guarantees, for the sheet as it stands at a window height, whatever it
 * decided (how text wraps differs by a few px between machines, so no count is fixed here):
 * - the sheet body does not scroll, unless one step and one news item alone are over it, and
 *   then those two show;
 * - no step held back would fit in the room left under the toggle: the next one's height and
 *   the gap above it are more than that room (with the toggle's own room added to it when that
 *   step is the last one waiting, as the toggle goes once every step shows);
 * - with a news item held back, every step shows only where they fit.
 * Logged as `sheet-body 1360×H` for the PR's numbers.
 */
async function fitHolds(page: Page, project: string, total: number, height: number) {
  const body = page.locator('.sbody').first();
  const at = `at 1360 × ${height}`;
  const m = await body.evaluate((e) => {
    const px = (v: string) => parseFloat(v) || 0;
    const last = e.lastElementChild!.getBoundingClientRect();
    const toggle = e.querySelector<HTMLElement>('.rsteps ~ button.more');
    const all = Array.from(e.querySelectorAll('button.more'), (b) => /^All (\d+)$/.exec(b.textContent ?? '')).find(Boolean);
    return {
      available: e.clientHeight,
      scroll: e.scrollHeight,
      content: last.bottom - e.getBoundingClientRect().top + e.scrollTop + px(getComputedStyle(e).paddingBottom),
      steps: e.querySelectorAll('.rsteps li').length,
      news: e.querySelectorAll('.rnews .ni').length,
      // every report there is, when some wait behind "All N"
      reports: all ? Number(all[1]) : null,
      stepGap: px(getComputedStyle(e.querySelector('.rsteps')!).rowGap),
      // the toggle's room: its height, its margins and the gap above it (lib/fit.ts measureSheet)
      toggle: toggle
        ? toggle.getBoundingClientRect().height + px(getComputedStyle(toggle).marginTop) + px(getComputedStyle(toggle).marginBottom) + px(getComputedStyle(toggle.parentElement!).rowGap)
        : 0,
    };
  });
  await sheetBodyHeight(page, project, '.sbody', `sheet-body 1360×${height}`);
  expect(m.steps, `advice steps shown ${at}`).toBeGreaterThanOrEqual(1);
  expect(m.news, `news items shown ${at}`).toBeGreaterThanOrEqual(1);
  // It scrolls only where one step and one news item alone are over the body (fitCounts'
  // `fits: false`), and then those two show: at 776, the Cape's and the worst case's are.
  if (m.scroll > m.available) expect([m.steps, m.news], `the sheet body scrolls ${at} (${m.scroll} px of content in ${m.available} px) with more than one step or news item shown`).toEqual([1, 1]);
  const room = m.available - m.content;
  const held = total - m.steps;
  const newsHeld = (m.reports == null ? m.news : Math.min(2, m.reports)) - m.news;
  if (newsHeld > 0 && m.steps === total) {
    await expect(stepsToggle(page), `no toggle with every step shown ${at}`).toHaveCount(0);
    expect(m.content, `with a news item held back, every step shows ${at} only where they fit`).toBeLessThanOrEqual(m.available);
  }
  if (!held) return;
  // the next step held back: shown, measured at the width the fit measures (no scrollbar), hidden again
  await expect(stepsToggle(page)).toHaveText(moreSteps(held));
  await stepsToggle(page).click();
  await expect(page.locator('.rsteps li')).toHaveCount(total);
  const next = await body.evaluate((e, i) => {
    const overflow = e.style.overflowY;
    e.style.overflowY = 'hidden';
    const h = e.querySelectorAll('.rsteps li')[i].getBoundingClientRect().height;
    e.style.overflowY = overflow;
    return h;
  }, m.steps);
  await stepsToggle(page).click();
  await expect(page.locator('.rsteps li')).toHaveCount(m.steps);
  const needs = next + m.stepGap - (held === 1 ? m.toggle : 0);
  // within a pixel: the fit worked from heights read a render earlier, which can differ by a fraction of one
  expect(needs, `step ${m.steps + 1} needs ${needs.toFixed(1)} px ${at}, and ${room.toFixed(1)} px are left: it would fit`).toBeGreaterThan(room - 1);
}

/**
 * fitHolds with the risk sheet as each window height in WINDOWS has it. At 1360 wide only the
 * sheet's height turns on the window's (it runs from 84 px below the top to 20 px above the
 * bottom), so its bottom is raised by 900 − H px rather than the window resized: resizing redraws
 * the globe in software on CI, which pushed this job past its 30 minutes. The body comes out at
 * the height the window gives it (checked), and the risk page is also loaded in a real 1360 × 776
 * window below. Back to 1360 × 900 after. The desktop project only: the tablet's and phone's
 * sheets keep their sizes, and the dark theme fits the same.
 */
async function fitsEachWindow(page: Page, project: string, total: number) {
  if (project !== 'desktop') return;
  const body = page.locator('.sbody').first();
  // the sheet's bottom: the stylesheet's (20 px) and `by` more; 0 gives it back to the stylesheet
  const raise = (by: number) =>
    body.evaluate((e, by) => {
      const sheet = e.closest<HTMLElement>('.sheet')!;
      sheet.style.bottom = '';
      if (by) sheet.style.bottom = `${parseFloat(getComputedStyle(sheet).bottom) + by}px`;
    }, by);
  // the sheet body's ResizeObserver refits before the next frame is painted
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const base = await body.evaluate((e) => e.clientHeight);
  for (const height of WINDOWS) {
    await raise(900 - height);
    await frames();
    expect(await body.evaluate((e) => e.clientHeight), `the sheet body as a 1360 × ${height} window has it`).toBe(base - (900 - height));
    await fitHolds(page, project, total, height);
  }
  await raise(0);
  await frames();
}

test.describe('signed out', () => {
  test.use({ signedIn: false });
  test('sign in', async ({ page }, info) => {
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await shot(page, '0-sign-in', info.project.name);
  });

  test('homepage sign-in opens the dashboard', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'A port closes. Which suppliers do you call first?' })).toBeVisible();
    await page.getByRole('banner').getByRole('link', { name: 'Sign in', exact: true }).filter({ visible: true }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.getByLabel('Email').fill('buyer@example.test');
    await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await openBriefing(page);
  });

  test('security headers', async ({ page }) => {
    const res = await page.goto('/');
    const h = res!.headers();
    expect(h['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
    const csp = h['content-security-policy'];
    // the build's own API (http://api.test for this build) and the street-level map tiles, nothing looser
    expect(csp).toContain("connect-src 'self' http://api.test https://tiles.openfreemap.org;");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).not.toContain('unsafe-eval');
    // the static privacy page (Google's OAuth consent links to it) runs under it too
    await page.goto('/privacy.html');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
});

test.describe('new workspace', () => {
  test.use({ state: 'new' });
  test('empty', async ({ page }, info) => {
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Nothing on this map is yours yet' })).toBeVisible();
    await expect(page.getByText('9 of 10 feeds reporting at last check')).toBeAttached();
    await mapSettled(page);
    await shot(page, '1-empty', info.project.name);
  });
});

test.describe('active workspace', () => {
  test('compliance task from creation to the list', async ({ page }) => {
    await page.goto('/compliance');
    await page.getByRole('tab', { name: 'Tasks', exact: true }).click();
    await page.getByRole('button', { name: 'New task' }).click();
    await page.getByLabel('Task title').fill('Check test waybill');
    await page.getByRole('button', { name: 'Create task' }).click();
    await expect(page.getByText('Check test waybill')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });

  test('connect', async ({ page }, info) => {
    await page.goto('/connect');
    await expect(page.getByRole('heading', { name: 'Connect a source' })).toBeVisible();
    await expect(page.getByText('Connected · live')).toBeVisible();
    const logos = page.locator('.ctile img');
    await expect(logos).toHaveCount(7);
    await expect.poll(() => logos.evaluateAll((images) => images.every((el) => (el as HTMLImageElement).naturalWidth > 0))).toBe(true);
    // a source is live: this is where tools are managed, not step 1 of the first flow
    await expect(page.getByText('Step 1 of 3')).toHaveCount(0);
    await mapSettled(page);
    await shot(page, '2-connect', info.project.name);
  });

  test('connect: an accounting tool, then what to read from it', async ({ page, network }, info) => {
    network.use(http.get(`${API}/v1/connections`, () => HttpResponse.json({ items: [connection, qbConnection] })));
    await page.goto('/connect');
    await expect(page.getByRole('button', { name: /Zoho Books/ })).toContainText('Suppliers, bills');
    await expect(page.getByRole('button', { name: /^Excel/ })).toContainText('OneDrive files');
    // the Risk manager lists QuickBooks under Connected sources too: open it from its tile
    await page.locator('.ctile', { hasText: 'QuickBooks' }).click();
    const panel = page.locator('.side, .fold, .src-side').filter({ visible: true });
    await panel.getByRole('button', { name: 'Choose what to read' }).click();
    await expect(panel.getByText('What to read')).toBeVisible();
    for (const name of ['Suppliers', 'Bills', 'Purchase orders']) await expect(panel.getByRole('button', { name })).toBeVisible();
    await mapSettled(page);
    await shot(page, '2d-accounting', info.project.name);
  });

  test('upload: drop zones, then invoices and orders read and checked', async ({ page }, info) => {
    await page.goto('/connect');
    await page.getByRole('button', { name: /Upload files/ }).click();
    // the side panel on a wide window, the fold of the sheet on a narrow one
    const zones = page.locator('.side .drops, .fold .drops, .src-side .drops').filter({ visible: true });
    await expect(zones.getByText('CSV or Excel (.xlsx), up to 4 MB')).toBeVisible();
    await mapSettled(page);
    await shot(page, '2b-upload', info.project.name);

    const demo = (f: string) => fileURLToPath(new URL(`../../../docs/demo/invoices/${f}`, import.meta.url));
    await zones.locator('input[multiple]').setInputFiles([
      demo('invoice-formosa-microcircuits-FMC-24117.pdf'),
      demo('invoice-formosa-microcircuits-FMC-24163.pdf'),
      demo('invoice-pearl-river-pcb-PR-88210.pdf'),
      demo('invoice-penang-semicon-PSA-5521.pdf'),
      demo('po-KC-PO-7741-shenzhen-lumen-optics.pdf'),
    ]);
    const dialog = page.getByRole('dialog', { name: 'Check what we read' });
    // drawn with pdf.js from the real files, then read (the reading is the fixture)
    await expect(dialog.getByText('5 documents from 3 suppliers. Fix anything misread, then save.')).toBeVisible({ timeout: 30_000 });
    await expect(dialog.locator('.dthumb img')).toHaveCount(5);
    await dialog.getByRole('button', { name: 'Save 5 documents' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Name the supplier on 1 document to save.');
    await shot(page, '2c-check-documents', info.project.name);

    await dialog.getByRole('region', { name: 'Invoice PR-88210' }).getByLabel('Supplier').fill('Pearl River PCB Works Co., Ltd.');
    await dialog.getByRole('button', { name: 'Save 5 documents' }).click();
    await expect(page).toHaveURL(new RegExp(`/sources/${PENDING}/confirm$`));
  });

  test('sources is the connect screen', async ({ page }) => {
    await page.goto('/sources');
    await expect(page.getByRole('heading', { name: 'Connect a source' })).toBeVisible();
    await expect(page).toHaveURL(/\/connect$/);
  });

  test('confirm', async ({ page }, info) => {
    await page.goto(`/sources/${PENDING}/confirm`);
    await expect(page.getByRole('heading', { name: 'Check how we read your sheet' })).toBeVisible();
    await expect(page.getByText('6 of 7 columns matched. One needs your choice.')).toBeVisible();
    await expect(page.getByText(/suppliers from 42 rows/).first()).toBeAttached();
    await mapSettled(page);
    await shot(page, '3-confirm', info.project.name);
  });

  test('assistant: the briefing, a why answer and a what-if answer', async ({ page }, info) => {
    const phone = info.project.name.startsWith('phone');
    await page.goto('/dashboard');
    await openBriefing(page);
    await expect(page.getByText('1 is High, 17 Low.')).toBeVisible();
    // the top three, then a row to the rest of the open risks (the board's "12 more open risks")
    await expect(page.getByRole('list', { name: 'Risks' }).getByRole('link')).toHaveCount(4);
    await expect(page.getByRole('link', { name: '15 more open risks' })).toHaveAttribute('href', '/register');
    await expect(page.locator('.ctok')).toContainText('Based on');
    await expect(page.getByText(/^Live · updated \d+ min ago$/)).toBeVisible();
    await mapSettled(page);
    // the vector globe: the imagery is off for screenshots (tests/e2e/fixtures.ts); globe.spec.ts checks it
    await expect(page.locator('.mapbox[data-imagery="off"]')).toBeAttached();
    // a circle per strait a drawn route passes, sized and labelled by the spend through it
    // its chip names the highest open risk there, and the ring takes that risk's severity colour
    await expect(page.locator('.mstrait', { hasText: 'Bab el-Mandeb · 61 High · $15.4M/yr' })).toBeAttached();
    await expect(page.locator('.mstrait.lv-high', { hasText: 'Bab el-Mandeb' })).toBeAttached();
    // no sea lanes at rest; the home site's house pin
    await expect(page.locator('.mapbox[data-hover-routes], .mapbox[data-whatif-routes]')).toHaveCount(0);
    await expect(page.locator('.msite.home')).toHaveCount(1);
    if (!phone) {
      // The card keeps its 16px stage insets. A late-feed notice has its own in-flow row;
      // dismissing it restores the original position under the 56px toolbar.
      const card = page.locator('aside.chat');
      const notice = page.getByRole('status').filter({ hasText: 'NewsData isn’t reporting.' });
      await expect(notice).toBeVisible();
      const floor = await notice.evaluate((node) => node.getBoundingClientRect().bottom);
      const box = await card.evaluate((e) => {
        const r = e.getBoundingClientRect();
        return { right: innerWidth - r.right, top: r.top, width: r.width, radius: getComputedStyle(e).borderTopLeftRadius, fits: innerHeight - r.bottom >= 12 };
      });
      expect(box).toEqual({ right: 16, top: floor + 16, width: info.project.use.viewport!.width > 1500 ? 400 : 380, radius: '12px', fits: true });
      await notice.getByRole('button', { name: 'Dismiss feed notice' }).click();
      await expect(notice).toHaveCount(0);
      await expect.poll(() => card.evaluate((node) => node.getBoundingClientRect().top)).toBe(72);
    }
    await shot(page, '4-briefing', info.project.name);

    await page.getByRole('button', { name: 'Why is Bab el-Mandeb at 61?' }).click();
    const log = page.getByRole('log');
    await expect(log.locator('.cuser', { hasText: 'Why is Bab el-Mandeb at 61?' })).toBeVisible();
    await expect(log.locator('.cbot .acard').getByText('Possible', { exact: true })).toBeVisible();
    await expect(page.locator('.mring')).not.toHaveCount(0);
    await mapSettled(page);
    await shot(page, '4-why', info.project.name);

    await page.getByRole('textbox', { name: 'Your question' }).fill('What if Bab el-Mandeb closes for a month?');
    await page.keyboard.press('Enter');
    await expect(log.getByRole('link', { name: 'Open what-if' })).toBeVisible();
    await expect(log.getByText('2 routes and 1 supplier get worse')).toBeVisible();
    // the closed strait, and the lanes that go round the Cape instead, orange
    await expect(page.locator('.mstrait.closed', { hasText: 'Bab el-Mandeb · Closed' })).toBeAttached();
    await expect(page.locator('.mapbox[data-whatif-routes]')).toBeAttached();
    await expect(page.locator('.mstrait', { hasText: /^Cape of Good Hope · / })).toBeAttached();
    await mapSettled(page);
    if (phone) await page.getByRole('textbox', { name: 'Your question' }).blur();
    await shot(page, '4-what-if', info.project.name);

    // a new chat clears it
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await expect(page.locator('.mstrait.closed')).toHaveCount(0);
    await openBriefing(page);
  });

  test('assistant: routes on hover, for a supplier and for a strait', async ({ page }, info) => {
    test.skip(info.project.name.startsWith('phone'), 'no hover on a phone (a tap on a circle is the same toggle)');
    await page.goto('/dashboard');
    await openBriefing(page);
    await mapSettled(page);
    // a strait: its routes drawn, the other circles dimmed, a tip with the routes and the spend
    const bab = page.locator('.mstrait', { hasText: 'Bab el-Mandeb ·' });
    await bab.locator('.disc').hover();
    await expect(bab).toHaveClass(/\blit\b/);
    await expect(bab.locator('.stip')).toBeVisible();
    await expect(bab.locator('.stip')).toContainText('Busan to Rotterdam');
    await expect(bab.locator('.stip')).toContainText('$15.4M/yr');
    await expect(page.locator('.mstrait.dim')).not.toHaveCount(0);
    await expect(page.locator('.mapbox[data-hover-routes="8"]')).toBeAttached();
    await page.waitForTimeout(900); // the 750 ms draw (at once under reduced motion)
    await shot(page, '4-hover-strait', info.project.name);
    await page.mouse.move(5, 300);
    await expect(page.locator('.mapbox[data-hover-routes]')).toHaveCount(0);
    await expect(page.locator('.mstrait.dim')).toHaveCount(0);
    await bab.locator('.disc').click();
    const details = page.getByRole('region', { name: 'Bab el-Mandeb' });
    await expect(details.getByRole('link', { name: 'View risk' })).toBeVisible();
    await details.getByRole('button', { name: 'Close map details' }).click();
    await expect(details).toHaveCount(0);

    const site = page.locator('.msite.home');
    const siteName = await site.locator('.slab').textContent();
    await site.click();
    const siteDetails = page.getByRole('region', { name: siteName! });
    await expect(siteDetails).toBeVisible();
    await siteDetails.getByRole('button', { name: 'Close map details' }).click();

    // a supplier (under a red story spot): its route drawn
    let found = false;
    const card = await page.locator('aside.chat').boundingBox();
    for (const spot of await page.locator('.mspot').all()) {
      const b = await spot.boundingBox();
      if (!b || (card && b.x + b.width > card.x)) continue; // not under the assistant card
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      if (await page.locator('.mapbox[data-hover-routes]').count()) {
        found = true;
        break;
      }
    }
    expect(found, 'a supplier under a story spot draws its route on hover').toBe(true);
    await page.waitForTimeout(900);
    await shot(page, '4-hover-supplier', info.project.name);
  });

  test('assistant: the history of chats and What I watch', async ({ page }, info) => {
    await page.goto('/dashboard');
    await openBriefing(page);
    await page.getByRole('button', { name: 'Chat history' }).click();
    const list = page.getByRole('list', { name: 'Your chats' });
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await expect(page.getByText('Only you can see your chats.')).toBeVisible();
    await mapSettled(page);
    await shot(page, '4-history', info.project.name);
    await page.getByRole('button', { name: 'Back to briefing' }).click();

    await page.getByRole('complementary', { name: 'Assistant' }).getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'What I watch' }).click();
    const sheet = page.getByRole('dialog', { name: 'What I watch' });
    await expect(sheet.getByRole('switch')).toHaveCount(10);
    await sheet.getByRole('switch', { name: 'Everything' }).click({ force: true });
    await sheet.getByRole('switch', { name: 'Cyber' }).click({ force: true });
    await expect(sheet.getByRole('button', { name: 'Save' })).toBeEnabled();
    await shot(page, '4-interests', info.project.name);
  });

  test.describe(() => {
    // the browser logs the 503 response itself; nothing else may be logged
    test.use({ allowConsole: [/Failed to load resource: the server responded with a status of 503/] });
    test('assistant: the assistant is busy (503)', async ({ page, network }, info) => {
      network.use(
        http.post(`${API}/v1/assistant/messages`, () =>
          HttpResponse.json({ type: 'about:blank', title: 'Unavailable', status: 503, code: 'assistant_unavailable', detail: 'The assistant is busy right now. Try again in a minute.' }, { status: 503 }),
        ),
      );
      await page.goto('/dashboard');
      await openBriefing(page);
      await page.getByRole('button', { name: 'Why is Bab el-Mandeb at 61?' }).click();
      await expect(page.getByRole('log').getByText('The assistant is busy right now. Try again in a minute.')).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Your question' })).toHaveValue('Why is Bab el-Mandeb at 61?');
      await mapSettled(page);
      await page.getByRole('textbox', { name: 'Your question' }).blur();
      await shot(page, '4-busy', info.project.name);
    });
  });

  test('overview opens the dashboard', async ({ page }) => {
    await page.goto('/overview');
    await openBriefing(page);
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('risks', async ({ page }, info) => {
    await page.goto('/risks');
    await expect(page.getByRole('heading', { name: 'Risks to your business', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Category: All 18 risks' })).toBeVisible();
    await expect(page.getByRole('link', { name: /New trade rules in the Netherlands/ })).toBeVisible();
    await mapSettled(page);
    await shot(page, '5-risks', info.project.name);
    await page.getByRole('button', { name: 'Close risks' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('complementary', { name: 'Risks' })).toHaveCount(0);
  });

  test('executive brief', async ({ page }, info) => {
    await page.goto('/executive');
    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Risk score' })).toBeVisible();
    await expect(page.getByRole('region', { name: /decisions waiting$/ }).getByRole('button', { name: 'Accept' })).toBeVisible();
    await expect.poll(() => page.locator('.ed-view').evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThan(3);
    await expect(page.getByText('stories', { exact: false })).toHaveCount(0);
    await shot(page, '5-overview', info.project.name);
    const phone = await page.locator('.tabbar').isVisible();
    if (phone) await page.locator('.tabbar').getByRole('link', { name: 'Brief' }).click();
    else await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Executive brief' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Executive brief' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Where risk is concentrated' })).toBeVisible();
    await shot(page, '5-executive', info.project.name);
    await page.getByRole('navigation', { name: 'Brief sections' }).getByRole('link', { name: 'Forecast' }).click();
    await expect(page.getByRole('heading', { name: 'Risk score and forecast' })).toBeVisible();
    await shot(page, '5-executive-forecast', info.project.name);
    await page.getByRole('navigation', { name: 'Brief sections' }).getByRole('link', { name: 'Recommendations' }).click();
    await expect(page.getByRole('heading', { name: 'What the AI suggests' })).toBeVisible();
    await shot(page, '5-executive-recommendations', info.project.name);
  });

  test('executive navigation keeps context and returns to the manager map', async ({ page }, info) => {
    await page.goto('/executive');
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    const tabbar = page.locator('.tabbar');
    const phone = await tabbar.isVisible();
    const more = tabbar.getByRole('button', { name: 'More' });
    const visit = async (name: string) => {
      const tab = { Risks: 'Risks', Scenarios: 'Scenarios', 'Executive brief': 'Brief', Overview: 'Overview' }[name];
      if (phone && tab) return tabbar.getByRole('link', { name: tab, exact: true }).click();
      if (phone) await more.click();
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: new RegExp(`^${name}( \\d+)?$`) }).click();
    };
    if (phone) {
      await more.click();
      await expect(page.locator('.hmain')).toHaveAttribute('inert', '');
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
      await expect(more).toHaveAttribute('aria-expanded', 'false');
    }
    await visit('Risks');
    const find = page.getByRole('searchbox', { name: 'Search risks' });
    await find.fill('no-such-qa-supplier');
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(find).toHaveValue('');
    await expect(page.locator('.rlist a.row').first()).toBeVisible();
    await shot(page, '5-risk-list', info.project.name);
    await page.locator('.rlist a.row').first().click();
    await expect(page.locator('.ed-risk-art')).toBeVisible();
    await expect(page).toHaveURL(/risks\/.*view=executive/);
    await visit('Scenarios');
    await expect(page.locator('#ed-event')).toBeVisible();
    await visit('Admin');
    const users = page.getByRole('region', { name: 'Workspace users' });
    await expect(users.getByRole('button', { name: 'Change role' }).first()).toBeVisible();
    if (phone) {
      expect(await users.locator('.atable-wrap').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
      await shot(page, 'admin-users', info.project.name);
    }
    await visit('Sources');
    await expect(page.getByRole('heading', { name: 'Sources', exact: true })).toBeVisible();
    if (phone) {
      await more.click();
      await page.getByRole('button', { name: 'Open Risk manager' }).click();
    } else {
      await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Risk manager' }).click();
    }
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.locator('.ed.hx.rm')).toBeVisible();
    await expect(page.locator('.ed.hx:not(.rm)')).toHaveCount(0);
  });

  test('risks for one entity', async ({ page }, info) => {
    const e = entities.find((x) => x.name === 'Formosa Microcircuits')!;
    await page.goto(`/register?entity=${e.id}`);
    await expect(page.getByLabel('Risks').getByTitle('Formosa Microcircuits', { exact: true })).toBeVisible();
    await expect(page.getByText('One entity')).toHaveCount(0);
    await mapSettled(page);
    await shot(page, '5-risks-entity', info.project.name);
  });

  test('risks to a risk and back', async ({ page }, info) => {
    // Going back while the risk screen's map work is still in flight removes its layers under
    // running tweens and pending writes: no console errors (the fixture fails the test on any).
    // The code is the same at every width, and three screens on SwiftShader are slow on CI.
    test.skip(info.project.name !== 'desktop', 'one width is enough');
    test.slow();
    await page.goto('/register');
    await expect(page.getByRole('link', { name: /New trade rules in the Netherlands/ })).toBeVisible();
    await mapSettled(page);
    const row = page.getByRole('link', { name: /New trade rules in the Netherlands/ });
    await row.hover();
    await row.click();
    await expect(page.getByText('What to do')).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('link', { name: /New trade rules in the Netherlands/ })).toBeVisible();
    await mapSettled(page);
  });

  test('risk', async ({ page }, info) => {
    const r = risks[1]; // the live Atlas Eindhoven risk: 2 news items and 3 steps shown
    await page.goto(`/risks/${r.id}`);
    await expect(page.getByRole('heading', { name: 'New trade rules in the Netherlands could hold up goods at your 2 sites.' })).toBeVisible();
    await expect(page.getByText('What to do')).toBeVisible();
    await expect(page.getByText('Up 3 since yesterday')).toBeVisible();
    await mapSettled(page);
    // The 1360 × 900 sheet fits; any advice that needs more space is one control away.
    await shot(page, '6-risk', info.project.name);
    await sheetBodyHeight(page, info.project.name);
    await noSheetScroll(page, info.project.name, '.sbody');
    if (info.project.name.startsWith('phone')) await allSteps(page);
    await fittedAdvice(page, riskDetail(r).advice!.text);
    await fitsEachWindow(page, info.project.name, 3);
    // the numbers: one tap away, in place, above the action bar
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Show the working' }).click();
    await expect(page.getByText(/noisy-OR of 4 items/)).toBeVisible();
    const inView = async () => {
      const [body, foot, steps] = await Promise.all([
        page.locator('.sbody').boundingBox(),
        page.locator('.sfoot').boundingBox(),
        page.locator('.how .step').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; })),
      ]);
      const first = steps[0];
      const last = steps[steps.length - 1];
      const whole = last.bottom - first.top <= foot!.y - body!.y - 40;
      return first.top >= body!.y - 1 && (whole ? last.bottom : first.bottom) <= foot!.y + 1;
    };
    await expect.poll(inView, { timeout: 5_000 }).toBe(true);
    await shot(page, '6-risk-working', info.project.name);
  });

  test('risk at a chokepoint', async ({ page }, info) => {
    test.skip(info.project.name.startsWith('phone') || info.project.name === 'tablet', 'the desktop map shows the pill');
    await page.goto(`/risks/${risks[0].id}`);
    await expect(page.getByRole('heading', { name: 'Shipments through Bab el-Mandeb may be delayed or rerouted.' })).toBeVisible();
    await mapSettled(page);
    await expect(page.locator('.mpill.show', { hasText: 'Bab el-Mandeb' })).toHaveCount(1);
    await shot(page, '6-risk-chokepoint', info.project.name);
    await sheetBodyHeight(page, info.project.name);
    await noSheetScroll(page, info.project.name, '.sbody');
    await fittedAdvice(page, riskDetail(risks[0]).advice!.text);
    await fitsEachWindow(page, info.project.name, 3);
  });

  test('risk in a 1360 × 776 window', async ({ page }, info) => {
    // The owner's window height, as a real window: the Netherlands page, where a step comes back
    // beside one news item (2 steps and 1 news item, here and on CI). The dark theme only: it is
    // the PR's screenshot, and fitsEachWindow checks every risk page at this height in the light one.
    test.skip(info.project.name !== 'desktop-dark', 'one window, in the dark theme');
    await page.setViewportSize({ width: 1360, height: 776 });
    await page.goto(`/risks/${risks[1].id}`);
    await expect(page.getByRole('heading', { name: 'New trade rules in the Netherlands could hold up goods at your 2 sites.' })).toBeVisible();
    await expect(page.getByText('What to do')).toBeVisible();
    await mapSettled(page);
    await shot(page, '6-risk-1360x776', info.project.name);
    await fitHolds(page, info.project.name, 3, 776);
  });

  test('risk at the limits', async ({ page }, info) => {
    // The worst case real data can reach (tests/fixtures/data.ts `worstCase`): a two-line place,
    // a why-sentence on three long-named critical sites, a trend line, two three-line headlines
    // clamped to two, and three advice steps of 20 long words. With every step it needs far more
    // sheet body than 1360 × 900 has (over 800 px in 720), so where the sheet has a fixed height
    // steps wait behind "N more steps", then a news item behind "All N" if the page needs it (and
    // a step comes back if one fits in the room it leaves), and the page fits; the phone's bottom
    // sheet scrolls and shows every step. How many of each show turns on a few px (6 px to spare
    // in one run, a line short in another), so this checks what holds whatever the page decided,
    // not the counts, here and at the shorter windows of fitsEachWindow.
    const desktop = info.project.name.startsWith('desktop');
    const total = worstCase.advice!.text.split('\n').length;
    await page.goto(`/risks/${worstCase.id}`);
    const title = page.getByRole('heading', { name: 'Strikes in the Democratic Republic of the Congo could stop deliveries.' });
    await expect(title).toBeVisible();
    await expect(page.getByText('Up 11 since yesterday')).toBeVisible();
    await expect(page.getByText('Kolwezi Northern Copper and Cobalt Refining Complex, a critical site, and 2 other sites are in the Democratic Republic of the Congo.')).toBeVisible();
    await mapSettled(page);
    // what the fixture claims: the title on two lines
    if (desktop) expect(await visibleTextLines(title)).toBe(2);
    await shot(page, '6-risk-worst-case', info.project.name);
    await sheetBodyHeight(page, info.project.name);
    await noSheetScroll(page, info.project.name, '.sbody');
    await fitsEachWindow(page, info.project.name, total);
    if (info.project.name.startsWith('phone')) return allSteps(page);
    // desktop and tablet: at least one step and one news item, the rest behind their toggles
    const { shown, held } = await heldBack(page, total);
    // every step with both news items needs over 100 px more than the 720 px body, so some always wait there
    if (desktop) expect(held, 'steps held back at 1360 × 900').toBeGreaterThan(0);
    // what the fixture claims for each headline shown: clamped from three lines to two, the
    // whole headline its tooltip. One held back for room is checked under "All N" below.
    const hidden: string[] = [];
    if (desktop) {
      for (const text of WORST_HEADLINES) {
        const link = headline(page, text);
        if (!(await link.count())) {
          hidden.push(text);
          continue;
        }
        await expect(link).toHaveAttribute('title', text);
        const { seen, full, lineHeight } = await link.evaluate((el) => ({ seen: el.clientHeight, full: el.scrollHeight, lineHeight: parseFloat(getComputedStyle(el).lineHeight) }));
        expect(Math.round(seen / lineHeight), text).toBe(2);
        expect(Math.round(full / lineHeight), text).toBeGreaterThanOrEqual(3);
      }
      expect(hidden.length, 'headlines checked in place').toBeLessThan(WORST_HEADLINES.length);
    }
    if (held) {
      // pressed, every step shows; then the toggle's hit area, focus ring, and Enter to collapse
      await showAllSteps(page, total);
      await sheetBodyHeight(page, info.project.name, '.sbody', 'sheet-body, all steps');
      const fewer = stepsToggle(page);
      // a 44 px hit area (the button and its ::after), and the keyboard's focus ring on it
      expect(await fewer.evaluate((el) => { const a = getComputedStyle(el, '::after'); return el.getBoundingClientRect().height - parseFloat(a.top) - parseFloat(a.bottom); })).toBeGreaterThanOrEqual(44);
      await shot(page, '6-risk-worst-case-steps', info.project.name);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      await expect(fewer).toBeFocused();
      expect(await fewer.evaluate((el) => [el.matches(':focus-visible'), getComputedStyle(el).outlineStyle, getComputedStyle(el).outlineWidth])).toEqual([true, 'solid', '2px']);
      await page.keyboard.press('Enter');
      await expect(page.locator('.rsteps li')).toHaveCount(shown);
      await expect(page.getByRole('button', { name: moreSteps(held) })).toBeFocused();
    }
    // a headline held back for room is a tap away: "All N" shows it, the whole headline its tooltip
    if (hidden.length) {
      await page.getByRole('button', { name: /^All \d+$/ }).click();
      for (const text of hidden) await expect(headline(page, text)).toHaveAttribute('title', text);
    }
  });

  // Pages real data comes close to (tests/fixtures/data.ts `hormuzCase`, `capeCase`): three advice
  // steps of three lines each, and the current full risk statement on two lines. Each must fit one 1360 × 900 view; how many steps that leaves turns on a
  // few px of text wrapping (Hormuz has 12 px to spare with 2 steps), so it is not fixed here.
  for (const [name, d, place] of [
    ['hormuz', hormuzCase, 'the Strait of Hormuz'],
    ['cape', capeCase, 'the Cape of Good Hope'],
  ] as const)
    test(`risk near the limits: ${place}`, async ({ page }, info) => {
      const total = d.advice!.text.split('\n').length;
      await page.goto(`/risks/${d.id}`);
      const title = page.getByRole('heading', { name: `Shipments through ${place} may be delayed or rerouted.`, exact: true });
      await expect(title).toBeVisible();
      await expect(page.getByText(`3 of your routes and 2 of your suppliers ship through ${place}.`)).toBeVisible();
      await mapSettled(page);
      await shot(page, `6-risk-${name}`, info.project.name);
      await sheetBodyHeight(page, info.project.name);
      await noSheetScroll(page, info.project.name, '.sbody');
      await fitsEachWindow(page, info.project.name, total);
      if (info.project.name.startsWith('phone')) return allSteps(page);
      const { held } = await heldBack(page, total);
      if (held) {
        await showAllSteps(page, total);
        await sheetBodyHeight(page, info.project.name, '.sbody', 'sheet-body, all steps');
      }
      if (info.project.name.startsWith('desktop')) {
        // The current heading is a full risk statement, not the old short location label.
        expect(await visibleTextLines(title)).toBe(2);
        for (const [i, step] of d.advice!.text.split('\n').entries()) {
          const li = page.locator('.rsteps li').nth(i);
          await expect(li).toHaveText(step);
          expect(await visibleTextLines(li), step).toBe(3);
        }
      }
    });

  test('scenario', async ({ page }, info) => {
    await page.goto('/scenarios');
    await expect(page.getByRole('heading', { name: 'Bab el-Mandeb closes' })).toBeVisible();
    await page.getByRole('button', { name: 'Run what-if' }).click();
    await expect(page.getByText('Who feels it first')).toBeVisible();
    await mapSettled(page);
    await shot(page, '7-scenario', info.project.name);
  });

  test('jump to', async ({ page, network }, info) => {
    test.skip(info.project.name.startsWith('phone'), 'Jump to opens from the sections menu on phones');
    // a long title stays on one line, cut with an ellipsis, with no sideways scroll
    const long = `${risks[0].title}: a long headline from the feed that runs well past the width of the palette`;
    network.use(http.get(`${API}/v1/risks`, () => HttpResponse.json({ items: [{ ...risks[0], title: long }, ...risks.slice(1)], next_cursor: null })));
    await page.goto('/risks');
    await expect(page.getByRole('link', { name: /New trade rules in the Netherlands/ })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+k');
    const dialog = page.getByRole('dialog', { name: 'Jump to' });
    await expect(dialog).toBeVisible();
    const label = dialog.getByTitle(long);
    await expect(label).toBeVisible();
    expect(await label.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis')).toBe(true);
    expect(await dialog.locator('.pl').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await mapSettled(page);
    await shot(page, '8-jump-to', info.project.name);
  });
});
