import { http, HttpResponse } from 'msw';
import { test, expect, openBriefing, shot } from './fixtures';
import { API } from '../fixtures/data';
import { chats, scenarioCard } from '../fixtures/assistant';

test.use({ colorScheme: 'dark' });

test.beforeEach(async ({ network }) => {
  // This panel is independent of the optional street tile provider.
  const maps = 'https://tiles.openfreemap.org';
  network.use(
    http.get(`${maps}/planet`, () => HttpResponse.json({ tilejson: '3.0.0', tiles: [`${maps}/fixture/{z}/{x}/{y}.pbf`], minzoom: 3, maxzoom: 14 })),
    http.get(`${maps}/fixture/:z/:x/:y`, () => new HttpResponse(new Uint8Array(), { headers: { 'Content-Type': 'application/x-protobuf' } })),
  );
});

test('opens and continues a real what-if chat; its actions do not cover other chats', async ({ page }, info) => {
  const saved = chats[1];
  await page.goto('/dashboard');
  await openBriefing(page);
  const panel = page.getByRole('complementary', { name: 'Assistant' });
  await panel.getByRole('button', { name: 'Chat history' }).click();
  await expect(panel.getByRole('heading', { name: 'Your chats' })).toBeVisible();
  await expect(panel.getByRole('textbox', { name: 'Your question' })).toHaveCount(0);
  const list = panel.getByRole('list', { name: 'Your chats' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  const trigger = list.getByRole('button', { name: `Options for ${chats[0].title}`, exact: true });
  await trigger.click();
  const actions = panel.getByRole('menu', { name: `Chat actions for ${chats[0].title}` });
  await expect(actions.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
  const listBox = await list.boundingBox();
  const menuBox = await actions.boundingBox();
  expect(menuBox!.y).toBeGreaterThanOrEqual(listBox!.y + listBox!.height);
  await shot(page, 'rm-assistant-history', info.project.name);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(actions).toHaveCount(0);

  await list.getByRole('button', { name: saved.title, exact: true }).click();
  const conversation = panel.getByRole('log', { name: 'Conversation' });
  const result = conversation.getByRole('article', { name: 'What-if result' });
  await expect(result.getByRole('img', { name: 'Now: 36' })).toBeVisible();
  await expect(result.getByRole('img', { name: 'If Bab el-Mandeb closes: 45' })).toBeVisible();
  await expect(result.getByText(/weighted by how critical each one is/)).toBeVisible();
  for (const score of await result.locator('.asc-value').all()) {
    expect(await score.evaluate((el) => el.scrollHeight <= el.clientHeight && getComputedStyle(el).whiteSpace === 'nowrap')).toBe(true);
  }
  await expect(result.getByRole('link', { name: 'Open what-if' })).toHaveAttribute('href', `/scenarios?id=${scenarioCard.scenario_id}`);
  await panel.getByRole('textbox', { name: 'Your question' }).fill(saved.title);
  await panel.getByRole('textbox', { name: 'Your question' }).press('Enter');
  const followups = conversation.getByRole('group', { name: 'Follow-up questions' });
  const follow = followups.getByRole('button', { name: 'Which data is this from?' });
  await expect(follow).toBeVisible();
  expect(await followups.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shot(page, 'rm-assistant-chat', info.project.name);
  await follow.click();
  await expect(conversation.getByText('9 of 10 feeds live')).toBeVisible();
  await panel.getByRole('button', { name: 'Chat history' }).click();
  await expect(panel.getByRole('list').getByRole('button', { name: saved.title, exact: true })).toHaveAttribute('aria-current', 'true');
});

test('an empty private history takes the user into a new chat', async ({ page, network }, info) => {
  network.use(http.get(`${API}/v1/assistant/chats`, () => HttpResponse.json({ items: [], next_cursor: null })));
  await page.goto('/dashboard');
  await openBriefing(page);
  const panel = page.getByRole('complementary', { name: 'Assistant' });
  await panel.getByRole('button', { name: 'Chat history' }).click();
  await expect(panel.getByRole('heading', { name: 'No chats yet' })).toBeVisible();
  await expect(panel.getByText('Only you can see your chats.')).toBeVisible();
  await shot(page, 'rm-assistant-history-empty', info.project.name);
  await panel.getByRole('button', { name: 'Ask a question' }).click();
  await expect(panel.getByRole('textbox', { name: 'Your question' })).toBeFocused();
});

test('opening the phone Ask tab does not send the navigation marker', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const sends: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url() === `${API}/v1/assistant/messages`) sends.push(r.postDataJSON().text); });
  await page.goto('/dashboard');
  await openBriefing(page);
  await page.locator('.tabbar').getByRole('link', { name: 'Ask', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Assistant' });
  await expect(panel.getByRole('textbox', { name: 'Your question' })).toBeFocused();
  await expect(panel.getByRole('log')).not.toContainText('These are the risks that touch you most.');
  expect(sends).toEqual([]);
});

test('an explicit question from another screen is sent once and keeps its reply when the URL clears', async ({ page }) => {
  const question = 'Which data is this from?';
  const sends: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url() === `${API}/v1/assistant/messages`) sends.push(r.postDataJSON().text); });
  await page.goto(`/dashboard?ask=${encodeURIComponent(question)}`);
  const log = page.getByRole('log', { name: 'Conversation' });
  await expect(log.getByText(question, { exact: true })).toBeVisible();
  await expect(log.getByText('9 of 10 feeds live')).toBeVisible();
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(sends).toEqual([question]);
});
