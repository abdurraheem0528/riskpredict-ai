// The Agent's journeys in a real browser, on the invented company (tests/fixtures/agent-chat.ts): a new chat, an answer
// and its card, a change confirmed, a file attached, the chats searched, and a question stopped.
import { agentHandlers, OPENING, type AgentOptions } from '../fixtures/agent-chat';
import { test, expect, shot } from './fixtures';

test.use({ colorScheme: 'dark' });

const quiet: AgentOptions = { home: { mode: 'assist', last_seen_at: null, changes: null, results: [], unread: 0, approvals: 0, opening: OPENING } };

// The mocked stream arrives in one piece here, so the steps one by one are checked in tests/unit/agent-chat.test.tsx.
test('a new chat shows it is working, answers with a card, and a change waits for Confirm', async ({ page, network }, info) => {
  network.use(...agentHandlers({ ...quiet, pace: 700 }));
  await page.goto('/agent');
  await expect(page.getByRole('heading', { level: 1, name: 'New chat' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Top risks' })).toBeVisible();
  await shot(page, 'agent-new', info.project.name);

  const box = page.getByRole('textbox', { name: 'Message RiskPredict' });
  await box.fill('Make a board deck');
  await box.press('Enter');
  const log = page.getByRole('log', { name: 'Conversation' });
  await expect(log.getByRole('status')).toBeVisible(); // it says it is working
  const deck = log.getByRole('article', { name: 'Document: Board risk update' });
  await expect(deck.getByRole('button', { name: 'Download as PowerPoint' })).toBeVisible();
  await expect(page).toHaveURL(/\/agent\?chat=/);

  await box.fill('Acknowledge the Taiwan Strait risk');
  await box.press('Enter');
  const ask = log.getByRole('article', { name: /^To confirm: Acknowledge/ });
  await ask.getByRole('button', { name: 'Acknowledge' }).click();
  await expect(log.getByRole('article', { name: /^Acknowledged: / }).getByRole('link', { name: 'Open risk' })).toBeVisible();
  await shot(page, 'agent-answer', info.project.name);
});

test('a file is attached, read and sent with the question', async ({ page, network }) => {
  network.use(...agentHandlers(quiet));
  await page.goto('/agent');
  await page.getByRole('button', { name: 'Add' }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: /Attach files/ }).click()]);
  await chooser.setFiles({ name: 'invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
  const given = page.getByRole('list', { name: 'With this message' });
  await expect(given.getByText('PDF', { exact: true })).toBeVisible();
  const box = page.getByRole('textbox', { name: 'Message RiskPredict' });
  await box.fill('What is the total?');
  await box.press('Enter');
  await expect(page.getByRole('log', { name: 'Conversation' }).getByRole('list', { name: 'Attached' })).toBeVisible();
  await expect(given).toHaveCount(0);
});

test('the chats are searched from the sidebar', async ({ page, network }, info) => {
  network.use(...agentHandlers(quiet));
  await page.goto('/agent');
  if (info.project.name === 'phone') await page.getByRole('button', { name: 'Chats', exact: true }).click();
  // the narrow sidebar is a rail; its Chats button opens the lists
  else if (info.project.name === 'tablet') await page.locator('.hside button.ag-rail', { hasText: 'Chats' }).click();
  await page.locator('.hside').getByRole('button', { name: 'Search chats' }).click();
  const found = page.getByRole('dialog', { name: 'Search chats' });
  await expect(found.getByRole('option').first()).toBeVisible(); // recent chats, before anything is typed
  await found.getByRole('combobox').fill('taiwan');
  await expect(found.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Which suppliers does the Taiwan Strait reach?' })).toBeVisible();
});

test('Stop leaves the question unasked', async ({ page, network }) => {
  network.use(...agentHandlers({ ...quiet, pace: 3000 }));
  let asked = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/assistant/messages')) asked++; });
  await page.goto('/agent');
  const box = page.getByRole('textbox', { name: 'Message RiskPredict' });
  await box.fill('What are our biggest risks?');
  await box.press('Enter');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByText('You stopped this')).toBeVisible();
  await expect(box).toHaveValue('What are our biggest risks?');
  expect(asked).toBe(1);
});
