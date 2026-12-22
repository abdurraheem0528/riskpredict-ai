// The assistant beside the globe: cards drawn from card data only, the 503 / 429 / network
// lines, history (open, continue, delete with Undo), "What I watch", and the focus a reply hands
// the globe. Fixtures: tests/fixtures/assistant.ts (the invented company).
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../setup';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { CardView } from '../../src/assistant/cards';
import { plainText, textBlocks } from '../../src/assistant/text';
import { ChatPanel, messageApplied, sourceTokens, splitHeadline, type Applied } from '../../src/assistant/ChatPanel';
import { QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider, useAuthStatus } from '../../src/app/Session';
import { MapRoot } from '../../src/map/MapRoot';
import { closedBy } from '../../src/screens/Home';
import { handlers } from '../fixtures/handlers';
import { answer, briefing, chats, riskCard, scenarioCard, sourcesCard, story } from '../fixtures/assistant';
import { API, WS, risks } from '../fixtures/data';
import type { Card } from '../../src/assistant/api';

function boot(path = '/') {
  localStorage.clear();
  localStorage.setItem('rp.refresh', 'test-refresh-token');
  localStorage.setItem('rp.workspace', WS);
  __resetAuth();
  window.history.replaceState(null, '', path);
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(<App client={client} />);
}
/** The panel opens on the briefing, as on the boards (RM-Home), with its header buttons. */
const openBriefing = async () => { await screen.findByRole('log', { name: 'Conversation' }); };
const composer = () => screen.getByRole('textbox', { name: 'Your question' });
const log = () => screen.getByRole('log');
const problem = (status: number, code: string, detail: string, headers: Record<string, string> = {}) =>
  HttpResponse.json({ type: 'about:blank', title: code, status, code, detail }, { status, headers });

describe('cards: drawn from the card data', () => {
  it('risks: rings, places, reach, links; the categories left out link to the filtered list', () => {
    const c: Card = { kind: 'risks', items: risks.slice(0, 3).map(story), total: 18, left_out: 3, left_out_by_category: [{ category: 'cyber', name: 'cyber', count: 3 }] };
    render(<CardView card={c} />);
    const rows = within(screen.getByRole('list', { name: 'Risks' })).getAllByRole('link');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveAttribute('href', `/risks/${risks[0].id}`);
    expect(within(rows[0]).getByRole('img', { name: 'Score 61 of 100, High' })).toBeInTheDocument();
    expect(within(rows[0]).getByText('Bab el-Mandeb')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '3 more in categories you don’t follow' })).toHaveAttribute('href', '/risks?category=cyber');
  });

  it('risks with more: the top three, then a row to the rest of the open risks', () => {
    const c: Card = { kind: 'risks', items: risks.slice(0, 3).map(story), total: 18, left_out: 0, left_out_by_category: [] };
    render(<CardView card={c} limit={3} more />);
    const rows = within(screen.getByRole('list', { name: 'Risks' })).getAllByRole('link');
    expect(rows).toHaveLength(4);
    expect(rows[3]).toHaveAccessibleName('15 more open risks');
    expect(rows[3]).toHaveAttribute('href', '/register');
  });

  it('risk: likelihood and impact as words, the explanation, up to three steps and reports with source and age', () => {
    render(<CardView card={{ ...riskCard, risk: { ...riskCard.risk, advice: 'One.\nTwo.\nThree.\nFour.' } }} />);
    expect(screen.getByText('Likelihood').nextSibling).toHaveTextContent(/^(Rare|Unlikely|Possible|Likely|Almost certain)$/);
    expect(screen.getByText('Impact').nextSibling).toHaveTextContent(/^(Negligible|Minor|Moderate|Major|Severe)$/);
    expect(within(screen.getByRole('list', { name: 'What to do' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['One.', 'Two.', 'Three.']);
    const ev = within(screen.getByRole('list', { name: 'Evidence' })).getAllByRole('listitem');
    expect(ev).toHaveLength(2);
    expect(ev[0]).toHaveTextContent('Houthis Strike Saudi Ports on Red Sea');
    expect(ev[0]).toHaveTextContent(/newsdata · 6 h ago/);
    // no percentages or raw factors
    expect(document.body.textContent).not.toMatch(/%|0\.\d/);
  });

  it('scenario: Now → If, stories before → after, what gets worse, the top three, and Open what-if; no days', () => {
    render(<CardView card={scenarioCard} />);
    expect(screen.getByRole('img', { name: 'Now: 36' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'If Bab el-Mandeb closes: 45' })).toBeInTheDocument();
    expect(screen.getByText('If Bab el-Mandeb closes')).toBeInTheDocument();
    expect(screen.getByText('18 → 19')).toBeInTheDocument();
    expect(screen.getByText('2 routes and 1 supplier get worse')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Biggest changes' })).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText('41 → 54')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open what-if' })).toHaveAttribute('href', `/scenarios?id=${scenarioCard.scenario_id}`);
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\bdays?\b|duration/i);
  });

  it('scenario: a failed run shows its error and no link', () => {
    render(<CardView card={{ ...scenarioCard, status: 'failed', error: 'The engine stopped before it finished.' }} />);
    expect(screen.getByText(/did not run\. The engine stopped before it finished\./)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open what-if' })).not.toBeInTheDocument();
  });

  it('sources: each source with its kind, rows and sync age, then the feeds line', () => {
    render(<CardView card={sourcesCard} />);
    const row = within(screen.getByRole('list', { name: 'Your data' })).getAllByRole('listitem')[0];
    expect(row).toHaveTextContent(sourcesCard.sources[0].name);
    expect(row).toHaveTextContent(/Google Sheet · \d+ rows?/);
    expect(row).toHaveTextContent(/Synced /);
    expect(screen.getByText('9 of 10 feeds live')).toBeInTheDocument();
  });

  it('web: each page with its title, site and date, opening in a new tab', () => {
    const at = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
    render(<CardView card={{ kind: 'web', query: 'Red Sea shipping attacks', results: [
      { title: 'Carriers keep ships away from the Red Sea', url: 'https://www.reuters.com/world/red-sea', site: 'reuters.com', date: at },
      { title: 'Maritime security notice', url: 'https://ukmto.org/notice', site: 'ukmto.org', date: null },
    ] }} />);
    const links = within(screen.getByRole('list', { name: 'From the web' })).getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', 'https://www.reuters.com/world/red-sea');
    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
    expect(links[0]).toHaveTextContent(/Carriers keep ships away from the Red Sea.*reuters\.com · /);
    expect(links[1]).toHaveTextContent(/ukmto\.org$/);
  });

  it('ignores numbers in the reply text', async () => {
    server.use(
      http.post(`${API}/v1/assistant/messages`, async () => {
        const a = answer('why');
        const m = { id: 'm2', role: 'assistant', created_at: new Date().toISOString(), text: 'Bab el-Mandeb is at 99, 90% likely, 12 routes.', cards: a.cards, focus: a.focus, suggestions: [] };
        return HttpResponse.json({ chat_id: 'c-1', user_message: { id: 'm1', role: 'user', text: 'Why?', created_at: m.created_at }, assistant_message: m }, { status: 201 });
      }),
    );
    boot();
    await userEvent.type(await screen.findByRole('textbox', { name: 'Your question' }), 'Why is Bab el-Mandeb at 61?{Enter}');
    const card = await within(log()).findByRole('article', { name: 'Risk answer' });
    expect(within(card).getByRole('img', { name: 'Score 61 of 100, High' })).toBeInTheDocument();
    expect(card.textContent).not.toMatch(/99|90|12 routes/);
  });
});

describe('the chat panel', () => {
  it('splits the headline after its first sentence, and names the sources', () => {
    expect(splitHeadline('18 risks touch Kestrel Components. All are Low.')).toEqual(['18 risks touch Kestrel Components.', 'All are Low.']);
    expect(splitHeadline('Nothing yet')).toEqual(['Nothing yet', '']);
    expect(sourceTokens(briefing().sources)).toEqual(['3 news reports', 'Suppliers sheet']);
  });

  it('shows the question at once, then "Checking your data", then the answer and its suggestions', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.post(`${API}/v1/assistant/messages`, async ({ request }) => {
        await gate;
        const b = (await request.json()) as { text: string };
        const a = answer(b.text);
        const at = new Date().toISOString();
        return HttpResponse.json({ chat_id: 'c-1', user_message: { id: 'u', role: 'user', text: b.text, created_at: at }, assistant_message: { id: 'a', role: 'assistant', text: a.text, created_at: at, cards: a.cards, focus: a.focus, suggestions: a.suggestions } }, { status: 201 });
      }),
    );
    boot();
    await userEvent.click(await screen.findByRole('button', { name: 'Why is Bab el-Mandeb at 61?' }));
    expect(within(log()).getByText('Why is Bab el-Mandeb at 61?')).toBeInTheDocument();
    expect(screen.getByText('Checking your data')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(composer()).toHaveFocus();
    release();
    expect(await screen.findByText(/two recent reports describe attacks/)).toBeInTheDocument();
    expect(screen.queryByText('Checking your data')).not.toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Follow-up questions' })).getByRole('button', { name: 'What if Bab el-Mandeb closes for a month?' })).toBeInTheDocument();
  });

  it('Shift+Enter makes a new line; a counter shows after 900 characters', async () => {
    boot();
    const box = await screen.findByRole('textbox', { name: 'Your question' });
    await userEvent.type(box, 'one{Shift>}{Enter}{/Shift}two');
    expect(box).toHaveValue('one\ntwo');
    await userEvent.clear(box);
    await userEvent.click(box);
    await userEvent.paste('x'.repeat(901));
    expect(screen.getByText('901/1000')).toBeInTheDocument();
    expect(box).toHaveAttribute('maxLength', '1000');
  });

  it('503: shows the detail as an assistant line and keeps the question in the composer', async () => {
    server.use(http.post(`${API}/v1/assistant/messages`, () => problem(503, 'assistant_unavailable', 'The assistant is busy right now. Try again in a minute.')));
    boot();
    await userEvent.type(await screen.findByRole('textbox', { name: 'Your question' }), 'Why is Bab el-Mandeb at 61?{Enter}');
    expect(await within(log()).findByText('The assistant is busy right now. Try again in a minute.')).toBeInTheDocument();
    expect(composer()).toHaveValue('Why is Bab el-Mandeb at 61?');
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  });

  it('429 with Retry-After: send waits out the countdown', async () => {
    server.use(http.post(`${API}/v1/assistant/messages`, () => problem(429, 'rate_limited', 'You have asked a lot in a short time.', { 'Retry-After': '2' })));
    boot();
    await userEvent.type(await screen.findByRole('textbox', { name: 'Your question' }), 'Why?{Enter}');
    expect(await within(log()).findByText('You have asked a lot in a short time.')).toBeInTheDocument();
    expect(composer()).toHaveValue('Why?');
    const wait = screen.getByRole('button', { name: /^Send \(wait [12] s\)$/ });
    expect(wait).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled(), { timeout: 4000 });
  });

  it('a network error says so plainly, with no retry of its own', async () => {
    let calls = 0;
    server.use(http.post(`${API}/v1/assistant/messages`, () => { calls++; return HttpResponse.error(); }));
    boot();
    await userEvent.type(await screen.findByRole('textbox', { name: 'Your question' }), 'Why?{Enter}');
    expect(await within(log()).findByText('Couldn’t reach RiskPredict. Check your connection and try again.')).toBeInTheDocument();
    expect(calls).toBe(1);
  });

  it('a briefing that fails to load offers a retry', async () => {
    server.use(http.get(`${API}/v1/assistant/briefing`, () => problem(500, 'internal', 'x')));
    boot();
    await openBriefing();
    expect(await within(await screen.findByRole('log')).findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('minimizes in one click and keeps the active thread draft through history and Escape', async () => {
    boot();
    await openBriefing();
    const history = async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Chat history' }));
      const list = await screen.findByRole('list', { name: 'Your chats' });
      await userEvent.click(within(list).getByRole('button', { name: /^What if Bab el-Mandeb/ }));
      await screen.findByRole('link', { name: 'Open what-if' });
    };
    await history();
    await userEvent.type(composer(), 'Draft to keep');
    await userEvent.click(screen.getByRole('button', { name: 'Minimize RiskPredict AI' }));
    expect(screen.queryByRole('log')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'RiskPredict AI' }));
    expect(composer()).toHaveValue('Draft to keep');
    await history();
    expect(composer()).toHaveValue('Draft to keep');
    const picker = document.createElement('div');
    picker.setAttribute('role', 'dialog');
    document.body.append(picker);
    try {
      await userEvent.keyboard('{Escape}');
      expect(composer()).toHaveValue('Draft to keep');
      picker.style.display = 'none';
      await userEvent.keyboard('{Escape}');
    } finally {
      picker.remove();
    }
    expect(screen.getByRole('button', { name: 'RiskPredict AI' })).toBeInTheDocument();
  });

  it('restores a sent conversation on reload without writing its text to history', async () => {
    const first = boot();
    await openBriefing();
    await userEvent.click(screen.getByRole('button', { name: 'Chat history' }));
    const list = await screen.findByRole('list', { name: 'Your chats' });
    await userEvent.click(within(list).getByRole('button', { name: /^What if Bab el-Mandeb/ }));
    await screen.findByRole('link', { name: 'Open what-if' });
    expect(JSON.stringify(window.history.state)).not.toContain('Mandeb');
    first.unmount();
    __resetAuth();
    render(<App client={makeQueryClient()} />);
    expect(await screen.findByRole('link', { name: 'Open what-if' })).toBeVisible();
  });

  it('history: lists chats, opens one and continues it', async () => {
    const bodies: { chat_id?: string; text: string }[] = [];
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'POST' && request.url.endsWith('/v1/assistant/messages')) bodies.push((await request.clone().json()) as { text: string });
    });
    boot();
    await openBriefing();
    await userEvent.click(await screen.findByRole('button', { name: 'Chat history' }));
    const list = await screen.findByRole('list', { name: 'Your chats' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('Only you can see your chats.')).toBeInTheDocument();
    await userEvent.click(within(list).getByRole('button', { name: /^What if Bab el-Mandeb closes for a month\?/ }));
    expect(await within(log()).findByRole('link', { name: 'Open what-if' })).toBeInTheDocument();
    await userEvent.type(composer(), 'Which data is this from?{Enter}');
    expect(await within(log()).findByText('9 of 10 feeds live')).toBeInTheDocument();
    expect(bodies.at(-1)).toEqual({ chat_id: chats[1].id, text: 'Which data is this from?', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    server.events.removeAllListeners();
  });

  it('an old saved reply with Markdown shows plain words, and "- " lines as a list', async () => {
    const old = {
      ...chats[1],
      messages: chats[1].messages.map((m) =>
        m.role === 'assistant'
          ? { ...m, text: '## What changes\nThe overall risk index would jump from **20.4 to 35.7**. … **Penang Semicon → Rotterdam** climbs from *19.0* to `59.4`.\n* Suez\n• Hormuz' }
          : m,
      ),
    };
    server.use(http.get(`${API}/v1/assistant/chats/${chats[1].id}`, () => HttpResponse.json(old)));
    boot();
    await openBriefing();
    await userEvent.click(await screen.findByRole('button', { name: 'Chat history' }));
    await userEvent.click(within(await screen.findByRole('list', { name: 'Your chats' })).getByRole('button', { name: /^What if Bab el-Mandeb closes for a month\?/ }));
    const text = await within(log()).findByText(/The overall risk index would jump from 20\.4 to 35\.7\./);
    expect(text).toHaveTextContent('The overall risk index would jump from 20.4 to 35.7. … Penang Semicon → Rotterdam climbs from 19.0 to 59.4.');
    expect(text.textContent).toMatch(/^What changes\nThe overall/);
    const items = text.closest('.cbody')!.querySelectorAll('ul li');
    expect([...items].map((li) => li.textContent)).toEqual(['Suez', 'Hormuz']);
    expect(log().textContent).not.toMatch(/[*#`•]/);
  });

  it('history: delete waits 5 s for Undo before it is sent', async () => {
    server.use(...handlers('active')); // its own list of chats
    const deletes: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'DELETE') deletes.push(request.url);
    });
    boot();
    await openBriefing();
    await userEvent.click(await screen.findByRole('button', { name: 'Chat history' }));
    const list = await screen.findByRole('list', { name: 'Your chats' });
    await userEvent.click(within(list).getByRole('button', { name: `Options for ${chats[0].title}` }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    await userEvent.click(within(document.querySelector<HTMLElement>('.cundo')!).getByRole('button', { name: 'Undo' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    // deleted for real this time
    await userEvent.click(within(list).getByRole('button', { name: `Options for ${chats[0].title}` }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(deletes).toEqual([]);
    await waitFor(() => expect(deletes).toHaveLength(1), { timeout: 7000 });
    expect(deletes[0]).toContain(`/v1/assistant/chats/${chats[0].id}`);
    server.events.removeAllListeners();
  }, 10_000);

  it('history: no chats yet', async () => {
    server.use(...handlers('active', { chats: false }));
    boot();
    await openBriefing();
    await userEvent.click(await screen.findByRole('button', { name: 'Chat history' }));
    expect(await screen.findByText('No chats yet')).toBeInTheDocument();
    expect(screen.getByText('Only you can see your chats.')).toBeInTheDocument();
  });

  it('a viewer can ask', async () => {
    server.use(...handlers('active', { role: 'viewer' }));
    boot();
    await userEvent.type(await screen.findByRole('textbox', { name: 'Your question' }), 'Why is Bab el-Mandeb at 61?{Enter}');
    expect(await within(log()).findByText(/two recent reports describe attacks/)).toBeInTheDocument();
  });
});

describe('What I watch', () => {
  const openSheet = async () => {
    // the chat panel's own More menu, not the phone tab bar's
    await userEvent.click((await screen.findAllByRole('button', { name: 'More' })).find((b) => b.classList.contains('cib'))!);
    await userEvent.click(screen.getByRole('menuitem', { name: 'What I watch' }));
    return screen.getByRole('dialog', { name: 'What I watch' });
  };

  it('Everything is on by default; turning it off offers the nine; the last one cannot turn off; Save sends them', async () => {
    server.use(...handlers('active')); // its own saved interests
    let saved: unknown;
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'PATCH') saved = await request.clone().json();
    });
    boot();
    await openBriefing();
    expect(await screen.findByText('Showing every kind of risk.')).toBeInTheDocument();
    const d = await openSheet();
    const every = within(d).getByRole('switch', { name: 'Everything' });
    expect(every).toBeChecked();
    const nine = within(d).getAllByRole('switch').slice(1);
    ['Natural hazards', 'Shipping and logistics', 'Geopolitics', 'Sanctions', 'Trade policy', 'Cyber', 'Financial', 'Labour', 'Other'].forEach((name, i) => expect(nine[i]).toHaveAccessibleName(name));
    expect(within(d).getByText('Ports, straits, carriers and delays')).toBeInTheDocument();
    expect(within(d).getByText('9 of 9 kinds selected')).toBeInTheDocument();
    for (const s of nine) expect(s).toBeDisabled();
    expect(within(d).getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.click(every);
    for (const s of nine) expect(s).toBeEnabled();
    for (const s of nine.slice(0, 8)) await userEvent.click(s);
    expect(nine[8]).toBeChecked();
    expect(nine[8]).toBeDisabled();
    expect(within(d).getByText('1 of 9 kinds selected')).toBeInTheDocument();
    await userEvent.click(within(d).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(saved).toEqual({ interests: ['other'] });
    // the briefing is fetched again and the hint is gone (interests are set)
    await waitFor(() => expect(screen.queryByText('Showing every kind of risk.')).not.toBeInTheDocument());
    server.events.removeAllListeners();
  });

  it('Escape closes an unsaved change without updating the workspace', async () => {
    server.use(...handlers('active'));
    boot();
    await openBriefing();
    const d = await openSheet();
    const every = within(d).getByRole('switch', { name: 'Everything' });
    await userEvent.click(every);
    await userEvent.click(within(d).getByRole('switch', { name: 'Cyber' }));
    expect(within(d).getByText('8 of 9 kinds selected')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'What I watch' })).not.toBeInTheDocument();
    const reopened = await openSheet();
    expect(within(reopened).getByRole('switch', { name: 'Everything' })).toBeChecked();
    expect(within(reopened).getByText('9 of 9 kinds selected')).toBeInTheDocument();
  });

  it('the first-run hint is dismissed per workspace', async () => {
    boot();
    await openBriefing();
    await userEvent.click(within(await screen.findByText('Showing every kind of risk.')).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Showing every kind of risk.')).not.toBeInTheDocument();
    expect(localStorage.getItem(`rp.interests-hint.${WS}`)).toBe('1');
  });

  it('is read-only for others', async () => {
    server.use(...handlers('active', { role: 'editor' }));
    boot();
    await openBriefing();
    const d = await openSheet();
    expect(within(d).getByText('Ask an admin to change this.')).toBeInTheDocument();
    for (const s of within(d).getAllByRole('switch')) expect(s).toBeDisabled();
    expect(within(d).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });
});

describe('focus: what a reply hands the globe', () => {
  it('a reply with places applies them; a scenario turns on the what-if with its closed straits', () => {
    const why = answer('why');
    const a = messageApplied(why)!;
    expect(a.focus.chokepoints).toEqual(['bab_el_mandeb']);
    expect(a.scenario).toBeNull();
    expect(closedBy(a).size).toBe(0);
    const w = messageApplied(answer('what if'))!;
    expect(w.scenario?.scenario_id).toBe(scenarioCard.scenario_id);
    expect([...closedBy(w)]).toEqual(['bab_el_mandeb']);
    // a failed scenario turns nothing on
    expect(messageApplied({ cards: [{ ...scenarioCard, status: 'failed' }], focus: { countries: [], ports: [], chokepoints: [], entity_ids: [], risk_ids: [] } })).toBeNull();
  });

  it('a reply applies its focus; a new chat, or Back to briefing, clears it', async () => {
    const onApply = vi.fn();
    localStorage.setItem('rp.refresh', 'test-refresh-token');
    localStorage.setItem('rp.workspace', WS);
    __resetAuth();
    function Harness() {
      return useAuthStatus() === 'signed-in' ? (
        <SessionProvider loading={null} error={() => null} noWorkspace={null}>
          <ChatPanel onApply={onApply} hasEntities />
        </SessionProvider>
      ) : null;
    }
    const client = makeQueryClient();
    render(
      <QueryClientProvider client={client}>
        <MapRoot><Harness /></MapRoot>
      </QueryClientProvider>,
    );
    await userEvent.type(await screen.findByRole('textbox', { name: 'Your question' }), 'What if Bab el-Mandeb closes for a month?{Enter}');
    await within(log()).findByRole('link', { name: 'Open what-if' });
    const a = onApply.mock.lastCall![0] as Applied;
    expect(a.focus.entity_ids).toHaveLength(2);
    expect([...closedBy(a)]).toEqual(['bab_el_mandeb']);
    await userEvent.click(screen.getAllByRole('button', { name: 'New chat' })[0]);
    expect(onApply).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole('link', { name: 'Open what-if' })).not.toBeInTheDocument();
    // a new chat starts from the suggestions; an opened chat applies its last answer; Back to briefing clears it
    await userEvent.click(await screen.findByRole('button', { name: 'Brief me on today’s risks' }));
    await userEvent.click(screen.getByRole('button', { name: 'Chat history' }));
    await userEvent.click(within(await screen.findByRole('list', { name: 'Your chats' })).getByRole('button', { name: /^Why is Bab el-Mandeb at 61\?/ }));
    await waitFor(() => expect((onApply.mock.lastCall![0] as Applied | null)?.focus.chokepoints).toEqual(['bab_el_mandeb']));
    await userEvent.click(screen.getByRole('button', { name: 'Chat history' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Back to briefing' }));
    expect(onApply).toHaveBeenLastCalledWith(null);
  });
});

describe('reply text: plain words, display only', () => {
  it('strips bold, italic, headings and backticks, keeps ids and plain text as written', () => {
    expect(plainText('The index would jump from **20.4 to 35.7**.')).toBe('The index would jump from 20.4 to 35.7.');
    expect(plainText('# Head\n* one __two__ _three_ `bab_el_mandeb`')).toBe('Head\n- one two three bab_el_mandeb');
    expect(plainText('bab_el_mandeb, 2*3*4, a * b, C#, 35.7 (Low)')).toBe('bab_el_mandeb, 2*3*4, a * b, C#, 35.7 (Low)');
  });

  // One edge case per pattern rewritten without lookbehind (Safari before 16.4).
  it('bold **x**: closes at the first "**", and an unpaired "**" is removed', () => {
    expect(plainText('**a** and **b**')).toBe('a and b');
    expect(plainText('#**)**(#**')).toBe('#)(#');
    expect(plainText('A reply cut short **20.4')).toBe('A reply cut short 20.4');
    expect(plainText('** not bold **')).toBe(' not bold ');
  });

  it('bold __x__ and italic _x_: ids and words with underscores stay', () => {
    expect(plainText('bab_el_mandeb, taiwan_strait, risk_score_v2, __init__.py')).toBe('bab_el_mandeb, taiwan_strait, risk_score_v2, init.py');
    expect(plainText('(__Formosa__) is _the_ supplier; x__y__ and a_b_c stay')).toBe('(Formosa) is the supplier; x__y__ and a_b_c stay');
    expect(plainText('_a_ _b_\n_c_')).toBe('a b\nc');
  });

  it('italic *x*: 2*3*4, a * b and a lone "*" stay', () => {
    expect(plainText('2*3*4, a * b, 5 * and *very* (*really*)')).toBe('2*3*4, a * b, 5 * and very (really)');
    expect(plainText('*a*,*b*')).toBe('a,b');
  });

  it('"* " and "• " bullets become one list', () => {
    expect(textBlocks('Routes:\n* Suez\n• Hormuz\n  * Bab el-Mandeb')).toEqual([
      { k: 'p', text: 'Routes:' },
      { k: 'list', items: ['Suez', 'Hormuz', 'Bab el-Mandeb'] },
    ]);
  });

  it('groups "- " lines into one list between paragraphs', () => {
    expect(textBlocks("Here's what I found:\n- A: 34, Low\n- B: 20, Low\nThat's all.")).toEqual([
      { k: 'p', text: "Here's what I found:" },
      { k: 'list', items: ['A: 34, Low', 'B: 20, Low'] },
      { k: 'p', text: "That's all." },
    ]);
  });
});
