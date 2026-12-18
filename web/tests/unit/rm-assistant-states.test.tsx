import { expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { CardView } from '../../src/assistant/cards';
import { server } from '../setup';
import { API, WS } from '../fixtures/data';
import { riskCard, sourcesCard } from '../fixtures/assistant';

it('retry repeats the failed question once, without erasing a new draft or duplicating its bubble', async () => {
  localStorage.clear();
  localStorage.setItem('rp.refresh', 'test-refresh-token');
  localStorage.setItem('rp.workspace', WS);
  __resetAuth();
  window.history.replaceState(null, '', '/dashboard');
  const requests: string[] = [];
  server.use(http.post(`${API}/v1/assistant/messages`, async ({ request }) => {
    const { text } = await request.json() as { text: string };
    requests.push(text);
    if (requests.length === 1) return HttpResponse.error();
    return HttpResponse.json({ chat_id: 'example', assistant_message: {
      id: 'example-reply', text: 'Here is your answer.', cards: [], suggestions: [],
    } });
  }));
  render(<App client={makeQueryClient()} />);
  const box = await screen.findByRole('textbox', { name: 'Your question' });
  await userEvent.type(box, 'First question?{Enter}');
  const alert = await within(screen.getByRole('log')).findByRole('alert');
  expect(requests).toEqual(['First question?']);
  await userEvent.clear(box);
  await userEvent.type(box, 'A different draft');
  await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Here is your answer.')).toBeInTheDocument();
  expect(within(screen.getByRole('log')).getAllByText('First question?')).toHaveLength(1);
  expect(requests).toEqual(['First question?', 'First question?']);
  expect(box).toHaveValue('A different draft');
  expect(within(screen.getByRole('log')).queryByRole('alert')).not.toBeInTheDocument();
});

it('uses evidence, spend and source status from the card, not the design examples', () => {
  const { rerender } = render(<CardView card={{ ...riskCard, risk: {
    ...riskCard.risk, entity: { ...riskCard.risk.entity, annual_spend: null, spend_currency: null },
  } }} />);
  const risk = screen.getByRole('article', { name: 'Risk answer' });
  expect(risk).toHaveTextContent(riskCard.risk.title);
  expect(risk).not.toHaveTextContent(/a year/);
  expect(within(risk).getByRole('heading', { name: 'Evidence' })).toBeVisible();
  expect(within(risk).getByRole('heading', { name: 'What to do' })).toBeVisible();

  rerender(<CardView card={{ ...sourcesCard, sources: [
    { ...sourcesCard.sources[0], status: 'error' },
    { ...sourcesCard.sources[0], id: 'two', name: 'New sheet', status: 'mapping_suggested' },
  ] }} />);
  expect(screen.getByRole('heading', { name: 'Your sources' })).toBeVisible();
  expect(screen.getByRole('link', { name: /Sync failed/ })).toHaveAttribute('href', '/connect');
  expect(screen.getByRole('link', { name: /Needs review/ })).toHaveAttribute('href', '/sources/two/confirm');

  rerender(<CardView card={{ kind: 'web', query: 'shipping', results: Array.from({ length: 6 }, (_, i) =>
    ({ title: `Report ${i}`, url: `https://example.com/${i}`, site: 'example.com', date: null })) }} />);
  expect(screen.getByRole('heading', { name: 'From the web' })).toBeVisible();
  expect(within(screen.getByRole('article', { name: 'Web results' })).getAllByRole('link')).toHaveLength(4);
});
