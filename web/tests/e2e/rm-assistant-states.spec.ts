import { http, HttpResponse } from 'msw';
import { API } from '../fixtures/data';
import { expect, openBriefing, shot, test } from './fixtures';

test.use({ colorScheme: 'dark', allowConsole: [/Failed to load resource: the server responded with a status of 503/] });

test('RM states: new chat, waiting, recoverable failure and a single user-initiated retry', async ({ page, network }, info) => {
  // The first reply is held so this is deterministic on a slow renderer, too.
  let finishFirst!: () => void;
  const first = new Promise<void>((done) => { finishFirst = done; });
  const endpoint = `${API}/v1/assistant/messages`;
  // Street-map tile availability is unrelated to the chat flow. Keep every
  // network response deterministic without changing the fixture error checks.
  const maps = 'https://tiles.openfreemap.org';
  network.use(
    http.get(`${maps}/planet`, () => HttpResponse.json({ tilejson: '3.0.0', tiles: [`${maps}/fixture/{z}/{x}/{y}.pbf`], minzoom: 3, maxzoom: 14 })),
    http.get(`${maps}/fixture/:z/:x/:y`, () => new HttpResponse(new Uint8Array(), { headers: { 'Content-Type': 'application/x-protobuf' } })),
  );
  const requests: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url() === endpoint) requests.push((req.postDataJSON() as { text: string }).text);
  });
  const message = 'The assistant is busy right now. Try again in a minute.';
  network.use(http.post(endpoint, async () => {
    await first;
    return HttpResponse.json({ status: 503, code: 'assistant_unavailable', detail: message }, { status: 503 });
  }, { once: true }));

  const width = info.project.name.startsWith('desktop') ? 1440 : info.project.name.startsWith('phone') ? 390 : 900;
  await page.setViewportSize({ width, height: width === 390 ? 844 : width === 1440 ? 900 : 1000 });
  await page.goto('/dashboard');
  await openBriefing(page);
  const panel = page.getByRole('complementary', { name: 'Assistant' });
  await expect(panel.getByRole('heading', { name: '18 risks touch Kestrel Components.' })).toBeVisible();
  await shot(page, 'rm-home-briefing', info.project.name);
  await panel.getByRole('button', { name: 'New chat' }).first().click();
  await expect(panel.getByRole('button', { name: 'Brief me on today’s risks' })).toBeVisible();
  const input = panel.getByRole('textbox', { name: 'Your question' });
  const question = 'Which data is this from?';
  await input.fill(question);
  await page.clock.install();
  try {
    await input.press('Enter');
    const waiting = panel.getByRole('status', { name: 'Checking your data' });
    await expect(waiting).toBeVisible();
    await expect(panel.getByRole('heading', { name: '18 risks touch Kestrel Components.' })).toHaveCount(0);
    const slow = panel.getByText('This can take up to a minute on the free plan.');
    await expect(slow).toHaveCount(0);
    await page.clock.fastForward(10_000);
    await expect(slow).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  } finally {
    finishFirst();
  }
  const alert = panel.getByRole('alert');
  await expect(alert).toContainText(message);
  await expect(input).toHaveValue(question);
  expect(requests).toEqual([question]);
  await alert.getByRole('button', { name: 'Try again' }).click();
  const log = panel.getByRole('log', { name: 'Conversation' });
  await expect(log.getByText('9 of 10 feeds live', { exact: true })).toBeVisible();
  await expect(log.getByText(question, { exact: true })).toHaveCount(1);
  await expect(panel.getByRole('status', { name: 'Checking your data' })).toHaveCount(0);
  expect(requests).toEqual([question, question]);
  const box = await panel.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
  await shot(page, 'rm-assistant-recovered-sources', info.project.name);
});
