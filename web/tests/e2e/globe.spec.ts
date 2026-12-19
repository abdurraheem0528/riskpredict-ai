// The satellite globe (src/map/imagery.ts): its textures load after the shell, it can be turned
// off (the vector globe stays), and a minute of idle rotation, for the frame times in the PR.
// Desktop only: the imagery is the same at every width.
import { test, expect, mapSettled, openBriefing } from './fixtures';

// The imagery on (the other specs use the vector globe: see ./fixtures.ts).
test.use({ imagery: true });

test.beforeEach(({ browserName: _b }, info) => {
  test.skip(info.project.name !== 'desktop', 'one width is enough');
});

test('the imagery layer is added and its three textures load', async ({ page }) => {
  const loaded = new Map<string, number>();
  page.on('response', (r) => {
    const m = /\/globe\/(day\.jpg|night\.jpg|water\.png)/.exec(r.url());
    if (m) loaded.set(m[1], r.status());
  });
  await page.goto('/dashboard');
  // Wait first for the slow software-rendered layer: the map and briefing load
  // concurrently. Both assertions still run at the initial overview zoom.
  await expect(page.locator('.mapbox[data-imagery="on"]')).toBeAttached({ timeout: 60_000 });
  await openBriefing(page);
  await expect.poll(() => [...loaded.entries()].sort(), { timeout: 30_000 }).toEqual([
    ['day.jpg', 200],
    ['night.jpg', 200],
    ['water.png', 200],
  ]);
  // Text in the DOM is not enough: a user must actually be able to read the
  // credit at the initial overview zoom, even before country labels appear.
  const credit = page.locator('.maplibregl-ctrl-attrib[open] .maplibregl-ctrl-attrib-inner');
  await expect(credit).toBeVisible();
  await expect(credit).toContainText('Imagery: NASA Earth Observatory (Blue Marble, Black Marble)');
});

test('with the imagery off, the vector globe stays and nothing is fetched', async ({ page }) => {
  let fetched = 0;
  page.on('request', (r) => {
    if (r.url().includes('/globe/')) fetched++;
  });
  await page.goto('/dashboard?imagery=off');
  await openBriefing(page);
  await mapSettled(page);
  await page.waitForTimeout(2000);
  await expect(page.locator('.mapbox[data-imagery="off"]')).toBeAttached();
  expect(fetched).toBe(0);
  await expect(page.locator('.maplibregl-ctrl-attrib')).not.toContainText('NASA');
});

test.describe('idle rotation', () => {
  // Motion on, at 1× pixel density as in live.spec.ts (software WebGL on CI).
  test.use({ reducedMotion: 'no-preference', deviceScaleFactor: 1 });

  test('a minute of idle rotation over the imagery: frame times', async ({ page }) => {
    test.setTimeout(180_000);
    // only the globe turns when idle; the map opens flat unless the globe was chosen
    await page.addInitScript(() => localStorage.setItem('rp.projection.v2', 'globe'));
    await page.goto('/dashboard');
    await openBriefing(page);
    await expect(page.locator('.mapbox[data-imagery="on"]')).toBeAttached({ timeout: 60_000 });
    const marker = page.locator('.mstrait').first();
    const before = await marker.evaluate((e) => (e.parentElement as HTMLElement).style.transform);
    const t = await page.evaluate(
      () =>
        new Promise<number[]>((done) => {
          const out: number[] = [];
          let last = performance.now();
          const end = last + 60_000;
          const step = (now: number) => {
            out.push(now - last);
            last = now;
            if (now < end) requestAnimationFrame(step);
            else done(out);
          };
          requestAnimationFrame(step);
        }),
    );
    // it turned
    expect(await marker.evaluate((e) => (e.parentElement as HTMLElement).style.transform)).not.toBe(before);
    const s = [...t].sort((a, b) => a - b);
    const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
    const d = `${t.length} frames in 60 s (${(t.length / 60).toFixed(1)} fps); frame time median ${q(0.5).toFixed(1)} ms, p95 ${q(0.95).toFixed(1)} ms, max ${s[s.length - 1].toFixed(1)} ms`;
    test.info().annotations.push({ type: 'rotation', description: d });
    console.log(`rotation · ${d}`);
    expect(t.length).toBeGreaterThan(60);
    const canvas = page.locator('.mapbox canvas.maplibregl-canvas');
    console.log('Idle canvas width', await canvas.evaluate((c) => c.getAttribute('width')));
    await page.keyboard.press('Shift');
    await expect.poll(() => canvas.evaluate((c) => Number(c.getAttribute('width')) - c.clientWidth)).toBe(0);
  });
});
