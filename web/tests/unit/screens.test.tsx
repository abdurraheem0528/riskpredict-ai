import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../setup';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { handlers } from '../fixtures/handlers';
import { API, PENDING, WS, workspace, entities, fields, preview, risks, sourcePending, suggestion, summary } from '../fixtures/data';
import type { SheetMeasure } from '../../src/lib/fit';

// jsdom lays nothing out, so the risk page's sheet measures no height and shows every step and
// news item. A test that sets `sheet.available` gets a laid-out sheet instead: 400 px of blocks,
// 54 px steps 6 px apart, 40 px news items 8 px apart, and 28 px for the toggle when it shows.
const sheet = vi.hoisted(() => ({
  available: 0,
  measure(body: HTMLElement): SheetMeasure {
    const items = [...body.querySelectorAll<HTMLElement>('[data-fit-key]')].map((el) => ({ key: el.dataset.fitKey!, height: el.dataset.fitKey!.startsWith('step') ? 54 : 40 }));
    const list = (kind: string, gap: number) => {
      const h = items.filter((i) => i.key.startsWith(kind)).map((i) => i.height);
      return h.length ? h.reduce((a, b) => a + b, 0) + gap * (h.length - 1) : 0;
    };
    const lists = list('step', 6) + list('news', 8);
    const toggle = body.querySelector('[data-fit="toggle"]') ? 28 : null;
    return { available: this.available, width: 392, content: 400 + lists + (toggle ?? 0), items, lists, gaps: { steps: 6, news: 8 }, toggle, skip: 0 };
  },
}));
vi.mock('../../src/lib/fit', async (load) => {
  const fit = await load<typeof import('../../src/lib/fit')>();
  return { ...fit, measureSheet: (body: HTMLElement) => (sheet.available ? sheet.measure(body) : fit.measureSheet(body)) };
});
afterEach(() => {
  sheet.available = 0;
});

function boot(path: string, signedIn = true) {
  localStorage.clear();
  if (signedIn) {
    localStorage.setItem('rp.refresh', 'test-refresh-token');
    localStorage.setItem('rp.workspace', WS);
  }
  __resetAuth();
  window.history.replaceState(null, '', path);
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(<App client={client} />);
}

describe('screens', () => {
  it('sends a signed-out visitor to sign in', async () => {
    boot('/dashboard', false);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/sign-in');
  });

  it('shows a wrong password plainly', async () => {
    boot('/sign-in', false);
    await userEvent.type(await screen.findByLabelText('Email'), 'mira.okafor@kestrel.test');
    await userEvent.type(screen.getByLabelText('Password'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong email or password.');
  });

  it('Empty: a new workspace, with feed counts from the API', async () => {
    server.use(...handlers('new'));
    boot('/dashboard');
    expect(await screen.findByRole('heading', { name: 'Nothing on this map is yours yet' })).toBeInTheDocument();
    expect(await screen.findByText('9 of 10 feeds reporting at last check')).toBeInTheDocument();
    // the down feed is named for hover and keyboard focus
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveTextContent('NewsData: paused by its rate limit (daily limit reached)');
    expect(screen.getByText(/recent reports from 10 global feeds/)).toBeInTheDocument();
    // six tools: three by name, so the line stays short
    expect(screen.getByText('Google Sheets, QuickBooks, Zoho Books and 3 more tools, or upload a file')).toBeInTheDocument();
    // Register and Scenarios wait for a source; one blue button.
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByText('Risks').closest('.si')).toHaveAttribute('aria-disabled', 'true');
    expect(document.querySelectorAll('.b.pri')).toHaveLength(1);
  });

  it('opens the feed status list without starting source setup', async () => {
    server.use(...handlers('new'));
    boot('/dashboard');
    await userEvent.click(await screen.findByRole('button', { name: /^Data feeds:/ }));
    const panel = await screen.findByRole('dialog', { name: 'Data feeds' });
    expect(window.location.pathname).toBe('/dashboard');
    expect(await within(panel).findByText('NewsData')).toBeInTheDocument();
    expect(within(panel).getByText(/Rate limited/)).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('link', { name: 'Workspace sources' }));
    expect(window.location.pathname).toBe('/connect');
    expect(await screen.findByRole('heading', { name: 'Connect a source' })).toBeInTheDocument();
  });

  it('Home: the briefing beside the globe, the top three stories, and a send button', async () => {
    boot('/dashboard');
    // the panel opens on the briefing, as on the boards
    await screen.findByRole('log', { name: 'Conversation' });
    expect(await screen.findByRole('heading', { name: /^18 risks touch Kestrel Components\./ })).toBeInTheDocument();
    expect(screen.getByText('1 is High, 17 Low.')).toBeInTheDocument();
    const top = screen.getByRole('list', { name: 'Risks' });
    const rows = within(top).getAllByRole('link');
    // the top three, then a row to the rest of the open risks
    expect(rows).toHaveLength(4);
    expect(rows[3]).toHaveAccessibleName('15 more open risks');
    expect(rows[0]).toHaveAttribute('href', `/risks/${risks[0].id}`);
    expect(within(rows[0]).getByText('Bab el-Mandeb')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Your question' })).toHaveAttribute('placeholder', 'Ask about a risk or what to do');
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'polite');
    // no internal words
    expect(document.body.textContent).not.toMatch(/signals matched|open stories|same country|noisy-OR/);
  });

  it('Executive: the Overview answers where we stand and what to decide; the brief has a heatmap, forecast and recommendations', async () => {
    localStorage.removeItem(`rp.decisions.${WS}`);
    boot('/executive');
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    const score = await screen.findByRole('region', { name: 'Risk score' });
    // the sentence names the biggest risk and the likely range
    expect(within(score).getByText(/mostly from Shipping through Bab el-Mandeb\. By \w+ it is likely between \d+ and \d+/)).toBeInTheDocument();
    // what the score is made of adds up to the score, and each part opens its risk
    const big = score.querySelector('.big .num')!.textContent;
    const pts = [...score.querySelectorAll('.why .pts')].map((b) => Number(b.textContent!.replace('+', '')));
    expect(pts.reduce((a, b) => a + b, 0)).toBe(Number(big));
    expect(within(score).getByRole('link', { name: /^Shipping through Bab el-Mandeb \+\d+$/ })).toHaveAttribute('href', `/risks/${risks[0].id}?view=executive`);
    expect(within(score).getByRole('img', { name: /^Risk score over the last month and the next 3 months\./ })).toBeInTheDocument();
    // the decision: accept, undo for 24 hours, then the next one
    const decision = screen.getByRole('region', { name: /decisions waiting$/ });
    expect(within(decision).getByRole('heading', { level: 3, name: /^Ask your carriers for transit times/ })).toBeInTheDocument();
    await userEvent.click(within(decision).getByRole('button', { name: 'Accept' }));
    expect(await within(decision).findByRole('status')).toHaveTextContent('Accepted by you just now.');
    expect(within(decision).getByRole('button', { name: /^Undo until/ })).toHaveFocus();
    expect(within(decision).getByRole('button', { name: /^Next: / })).toBeInTheDocument();
    await userEvent.click(within(decision).getByRole('button', { name: /^Undo until/ }));
    expect(await within(decision).findByRole('button', { name: 'Accept' })).toBeInTheDocument();
    // the highest risks, and what is sample says so
    const top = screen.getByRole('region', { name: 'Highest risks' });
    expect(within(top).getAllByRole('link')[0]).toHaveAttribute('href', `/risks/${risks[0].id}?view=executive`);
    expect(within(decision).getByText(/Exposure reductions, owners, due dates, and past success rates are sample values\. Decisions are saved in this browser\./)).toBeInTheDocument();
    expect(screen.getByText(/Up \d+ in 30 days|No change in 30 days|Down \d+ in 30 days/)).toBeInTheDocument();
    expect(screen.getByText(/Score accuracy 86%/)).toBeInTheDocument();

    // the brief: heatmap, forecast with its range, recommendations with history
    await userEvent.click(screen.getByRole('link', { name: 'Executive brief' }));
    expect(window.location.search).toBe('?panel=brief');
    expect(await screen.findByRole('heading', { name: 'Where risk is concentrated' })).toBeInTheDocument();
    expect(screen.getByRole('grid', { name: 'Risks by likelihood and impact' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Forecast' }));
    expect(await screen.findByRole('heading', { name: 'Risk score and forecast' })).toBeInTheDocument();
    const ahead = screen.getByRole('radiogroup', { name: 'Forecast' });
    await userEvent.click(within(ahead).getByRole('radio', { name: '12 months' }));
    expect(within(ahead).getByRole('radio', { name: '12 months' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('img', { name: /the next year\./ })).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(14);
    await userEvent.click(screen.getByRole('link', { name: 'Recommendations' }));
    expect(await screen.findByRole('heading', { name: 'What the AI suggests' })).toBeInTheDocument();
    const recs = screen.getByRole('region', { name: 'What the AI suggests' });
    await userEvent.click(within(recs).getAllByRole('button', { name: 'Accept' })[0]);
    const history = screen.getByRole('region', { name: 'History' });
    expect(await within(history).findByText(/^Accepted by you/)).toBeInTheDocument();

    // the view switch knows where it is, and goes back to the Risk manager
    const view = screen.getByRole('group', { name: 'View' });
    expect(within(view).getByRole('button', { name: 'Executive' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(within(view).getByRole('button', { name: 'Risk manager' }));
    expect(window.location.pathname).toBe('/dashboard');
    expect(document.body.textContent).not.toMatch(/stories|noisy-OR/);
    localStorage.removeItem(`rp.decisions.${WS}`);
  });

  it('Executive: a workspace created today has no invented history, money or compliance', async () => {
    server.use(
      http.get(`${API}/v1/me`, () => HttpResponse.json({ user: { id: 'u', email: 'a@b.test', display_name: 'A' }, memberships: [{ workspace: { ...workspace, created_at: new Date().toISOString() }, role: 'owner' }] })),
      http.get(`${API}/v1/compliance/summary`, () => HttpResponse.json({ compliance_index: 100, band: 'green', regulations_count: 0, open_gaps: 0, critical_gaps: 0, overdue_tasks: 0, open_tasks: 0, documents_count: 0, recent_updates: [] })),
      http.get(`${API}/v1/entities`, () => HttpResponse.json({ items: [], next_cursor: null })),
    );
    localStorage.removeItem(`rp.decisions.${WS}`);
    boot('/executive');
    const score = await screen.findByRole('region', { name: 'Risk score' });
    expect(within(score).getByText('History starts today')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/in 30 days|Score accuracy/);
    expect(within(score).getByRole('img', { name: /^Risk score today and the forecast for the next 3 months\./ })).toBeInTheDocument();
    expect(screen.getByText('Today and the next 3 months')).toBeInTheDocument();
    expect(screen.getByText(/Today’s score, risks, suppliers, spend and compliance are live\./)).toBeInTheDocument();
    const figs = screen.getByRole('region', { name: 'Key figures' });
    expect(within(figs).getByText('Not estimated yet')).toBeInTheDocument();
    expect(within(figs).getByText('Add annual spend to your suppliers')).toBeInTheDocument();
    expect(figs.textContent).not.toMatch(/\$0|€0/);
    expect(await within(figs).findByText('Not set up')).toBeInTheDocument();
    expect(within(figs).getByText('Add the rules you follow')).toBeInTheDocument();
    expect(within(figs).queryByText('On track')).toBeNull();
    expect(screen.getByRole('region', { name: /decisions waiting$/ })).not.toHaveTextContent(/of [$€£]0/);
    // the brief's forecast cannot offer a past that does not exist
    await userEvent.click(screen.getByRole('link', { name: 'Executive brief' }));
    await userEvent.click(await screen.findByRole('link', { name: 'Forecast' }));
    const back = await screen.findByRole('radiogroup', { name: 'Past' });
    expect(within(back).getByRole('radio', { name: /^1 month/ })).toHaveAttribute('aria-disabled', 'true');
    expect(within(back).getByRole('radio', { name: /^3 months/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(/^Showing today only/)).toBeInTheDocument();
    localStorage.removeItem(`rp.decisions.${WS}`);
  });

  it('Risks tab: counts stories', async () => {
    server.use(http.get(`${API}/v1/risks/summary`, () => HttpResponse.json({ ...summary, story_count: 41, open_count: 66, story_scores: [72, 61, ...Array(39).fill(12)] })));
    boot('/dashboard');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(await within(nav).findByTitle('41 risks')).toHaveTextContent('41');
    const risksLink = await within(nav).findByRole('link', { name: /^Risks/ });
    expect(risksLink).toHaveAttribute('href', '/register');
    await userEvent.click(risksLink);
    expect(await screen.findByRole('heading', { name: 'Risks to your business' })).toBeInTheDocument();
  });

  it('Risks: shows the Executive risk feed, with filters and a way back to the map', async () => {
    boot('/risks');
    expect(await screen.findByRole('heading', { name: 'Risks to your business' })).toBeInTheDocument();
    await screen.findByText('Shipments through Bab el-Mandeb may be delayed or rerouted.');
    const panel = screen.getByRole('complementary', { name: 'Risks' });
    const rows = within(panel).getAllByRole('link');
    expect(rows).toHaveLength(18);
    expect(rows[0]).toHaveAttribute('href', `/risks/${risks[0].id}`);
    expect(within(rows[1]).getByText('New trade rules in the Netherlands could hold up goods at your 2 sites.')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Reaches 2 sites')).toBeInTheDocument();
    const filters = within(panel).getByRole('button', { name: 'Category: All 18 risks' });
    await userEvent.click(filters);
    expect(within(panel).getByRole('menuitemradio', { name: /^Shipping/ })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(within(panel).getByRole('button', { name: /^Sort/ }));
    await userEvent.click(within(panel).getByRole('menuitemradio', { name: 'Newest first' }));
    expect(within(panel).getByRole('button', { name: /^Sort/ })).toHaveTextContent('Newest first');
    await userEvent.click(within(panel).getByRole('button', { name: 'Close risks' }));
    expect(window.location.pathname).toBe('/dashboard');
    expect(screen.queryByRole('complementary', { name: 'Risks' })).not.toBeInTheDocument();
  });

  it('Risks: /register is the same list', async () => {
    boot('/register');
    expect(await screen.findByRole('heading', { name: 'Risks to your business' })).toBeInTheDocument();
    expect(await screen.findByText('Shipments through Bab el-Mandeb may be delayed or rerouted.')).toBeInTheDocument();
  });

  it('Home: /overview opens the briefing', async () => {
    // (a typed or bookmarked /overview is replaced by /dashboard before the first render: tests/e2e)
    boot('/overview');
    await screen.findByRole('log', { name: 'Conversation' });
    expect(await screen.findByRole('heading', { name: /^18 risks touch Kestrel Components\./ })).toBeInTheDocument();
  });

  it('Risks: filtered to one entity, it names the entity', async () => {
    const e = entities.find((x) => x.name === 'Formosa Microcircuits')!;
    boot(`/register?entity=${e.id}`);
    expect(await screen.findByTitle('Formosa Microcircuits')).toHaveTextContent('Formosa Microcircuits');
    expect(screen.queryByText('One entity')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Show all' })).toHaveAttribute('href', '/register');
  });

  it('Main: an empty register says so', async () => {
    server.use(
      http.get(`${API}/v1/risks`, () => HttpResponse.json({ items: [], next_cursor: null })),
      http.get(`${API}/v1/risks/summary`, () => HttpResponse.json({ open_count: 0, by_category: {}, by_status: {}, max_score: null, top: [], last_scored_at: null, feeds_as_of: null })),
    );
    boot('/register');
    expect(await screen.findByText('No open risks. New ones appear here as the feeds find them.')).toBeInTheDocument();
  });

  it('Main: a failed load offers a retry', async () => {
    server.use(http.get(`${API}/v1/risks`, () => HttpResponse.json({ code: 'internal', status: 500, title: 'x', type: 'about:blank' }, { status: 500 })));
    boot('/register');
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('Risk: the place, why it reaches you, the score and its move, the receipt, the news and what to do', async () => {
    let patched = '';
    server.use(
      http.patch(`${API}/v1/risks/:id`, async ({ request }) => {
        patched = ((await request.json()) as { status: string }).status;
        return HttpResponse.json({ ...risks[1], status: patched });
      }),
    );
    const r = risks[1]; // the live Atlas Eindhoven risk
    boot(`/risks/${r.id}`);
    expect(await screen.findByRole('heading', { name: 'New trade rules in the Netherlands could hold up goods at your 2 sites.' })).toBeInTheDocument();
    for (const link of screen.getAllByRole('link', { name: /^Risks/ })) expect(link).toHaveAttribute('href', '/register');
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.getByText('Atlas Eindhoven Assembly Plant, a critical site, and Atlas Rotterdam Distribution Centre are in the Netherlands.')).toBeInTheDocument();
    expect(screen.getByText('30')).toHaveClass('figxl');
    expect(screen.getByText('Up 3 since yesterday')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Score 30 out of 100: Low' })).toBeInTheDocument();
    expect(screen.getByText('Likely')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByText(/^4 reports (in \d days|on \d+ \w+) name the Netherlands$/)).toBeInTheDocument();
    expect(screen.getByText('60%')).toBeInTheDocument();
    expect(screen.getByText('Trade policy, at a site you rated critical')).toBeInTheDocument();
    // the two strongest whole headlines; the stronger one the feed cut off waits for "All 4"
    const lead = screen.getByRole('link', { name: /Dutch Government Lobbies Against US Chip Export Bill/ });
    expect(lead).toHaveAttribute('href', 'https://news.example.test/dutch-lobby');
    // two lines at most, cut with an ellipsis; the whole headline is the link's name and its tooltip
    expect(lead).toHaveClass('clamp2');
    expect(lead).toHaveAttribute('title', 'Dutch Government Lobbies Against US Chip Export Bill');
    expect(lead).toHaveAccessibleName('Dutch Government Lobbies Against US Chip Export Bill (opens the source)');
    expect(document.querySelectorAll('.rnews .ni')).toHaveLength(2);
    expect(document.querySelectorAll('.rnews .ni .clamp2')).toHaveLength(2);
    expect(screen.queryByText(/ASML Caught in US-China Chip Battle/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'All 4' }));
    // strongest first; the cut headline ends in "…"
    const all = [...document.querySelectorAll('.rnews .ni a')].map((x) => x.getAttribute('title'));
    expect(all).toEqual([
      "ASML Caught in US-China Chip Battle as Netherlands Vows to Resist Trump's Proposed Export Curbs: 'We Will…",
      'Dutch Government Lobbies Against US Chip Export Bill',
      'Dutch cabinet weighs wider licence rules for chipmaking tool exports',
      'Netherlands and US at odds over curbs on chip equipment sales',
    ]);
    expect(screen.getByRole('link', { name: /'We Will… \(opens the source\)$/ })).toHaveClass('clamp2');
    await userEvent.click(screen.getByRole('button', { name: 'Fewer' }));
    expect(document.querySelectorAll('.rnews .ni')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'All 4' }));
    expect(screen.getByText('Written by AI from these reports')).toBeInTheDocument();
    expect(screen.getByText(/which tools or spares would need a new export licence/)).toBeInTheDocument();
    expect(document.querySelectorAll('.rsteps li')).toHaveLength(3);
    // gone: the tiles, the formula and the footer line; the sentence names both sites
    expect(document.body.textContent).not.toMatch(/signals matched|since the last one|Sources:|noisy-OR|same country|The same story also reaches/);
    // the working is one tap away
    await userEvent.click(screen.getByRole('button', { name: 'More actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Show the working' }));
    const how = screen.getByRole('region', { name: 'How this was scored' });
    expect(within(how).getByText(/noisy-OR of 4 items/)).toBeInTheDocument();
    expect(within(how).getByText('country: Netherlands (NLD)')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    await screen.findByText('Marked acknowledged');
    expect(patched).toBe('acknowledged');
  });

  it('Risk: a chokepoint story counts what ships through it; a market move says what moved', async () => {
    boot(`/risks/${risks[0].id}`);
    expect(await screen.findByRole('heading', { name: 'Shipments through Bab el-Mandeb may be delayed or rerouted.' })).toBeInTheDocument();
    expect(screen.getByText('8 of your routes and 7 of your suppliers ship through Bab el-Mandeb.')).toBeInTheDocument();
    expect(screen.getByText('Up 9 since yesterday')).toBeInTheDocument();
    expect(screen.getByText(/^2 reports (in \d days|on \d+ \w+) mention Bab el-Mandeb$/)).toBeInTheDocument();
  });

  it('Risk: a market move says what moved, and has no news', async () => {
    const fx = risks.find((x) => x.category === 'financial')!;
    boot(`/risks/${fx.id}`);
    expect(await screen.findByRole('heading', { name: 'A swing in the Taiwan dollar could raise what you pay suppliers.' })).toBeInTheDocument();
    expect(screen.getByText('An unusual move in EUR/TWD')).toBeInTheDocument();
    expect(screen.queryByText('The news')).not.toBeInTheDocument();
    expect(screen.getByText('From the playbook')).toBeInTheDocument();
  });

  it('Risk: steps the sheet has no room for wait behind "2 more steps"', async () => {
    // three steps and two news items need 662 px; two steps and the toggle 630; one step 570
    sheet.available = 600;
    boot(`/risks/${risks[1].id}`);
    expect(await screen.findByRole('heading', { name: 'New trade rules in the Netherlands could hold up goods at your 2 sites.' })).toBeInTheDocument();
    const steps = () => [...document.querySelectorAll('.rsteps li')].map((li) => li.textContent);
    expect(steps()).toHaveLength(1);
    expect(steps()[0]).toMatch(/^Ask the Eindhoven plant’s equipment suppliers/);
    expect(document.querySelectorAll('.rnews .ni')).toHaveLength(2);
    const more = screen.getByRole('button', { name: '2 more steps' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(more).toHaveAttribute('aria-controls', document.querySelector('.rsteps')!.id);
    expect(more).toHaveClass('more');
    // the label stays as it was
    expect(screen.getByText('Written by AI from these reports')).toBeInTheDocument();
    await userEvent.click(more);
    expect(steps()).toHaveLength(3);
    expect(more).toHaveTextContent('Fewer');
    expect(more).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(more);
    expect(steps()).toHaveLength(1);
    expect(more).toHaveAccessibleName('2 more steps');
  });

  it('Risk: one step short of room says "1 more step"', async () => {
    sheet.available = 640;
    boot(`/risks/${risks[1].id}`);
    expect(await screen.findByRole('button', { name: '1 more step' })).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelectorAll('.rsteps li')).toHaveLength(2);
  });

  it('Risk: with one step still too tall, a news item waits behind "All N"', async () => {
    sheet.available = 560; // one step and both news items need 570
    boot(`/risks/${risks[0].id}`); // Bab el-Mandeb: two reports, so no "All" button until one is held back
    expect(await screen.findByRole('heading', { name: 'Shipments through Bab el-Mandeb may be delayed or rerouted.' })).toBeInTheDocument();
    expect(document.querySelectorAll('.rsteps li')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '2 more steps' })).toBeInTheDocument();
    expect(document.querySelectorAll('.rnews .ni')).toHaveLength(1);
    const all = screen.getByRole('button', { name: 'All 2' });
    await userEvent.click(all);
    expect(document.querySelectorAll('.rnews .ni')).toHaveLength(2);
    expect(all).toHaveTextContent('Fewer');
  });

  it('Risk: the narrow layout shows every step, with no toggle (its bottom sheet scrolls)', async () => {
    sheet.available = 300;
    const narrow = (q: string) => ({ matches: q === '(max-width: 760px)', media: q, addEventListener: () => {}, removeEventListener: () => {} });
    window.matchMedia = vi.fn(narrow) as unknown as typeof window.matchMedia;
    try {
      boot(`/risks/${risks[1].id}`);
      expect(await screen.findByRole('heading', { name: 'New trade rules in the Netherlands could hold up goods at your 2 sites.' })).toBeInTheDocument();
      expect(document.querySelectorAll('.rsteps li')).toHaveLength(3);
      expect(document.querySelectorAll('.rnews .ni')).toHaveLength(2);
      expect(screen.queryByRole('button', { name: /more steps?$/ })).not.toBeInTheDocument();
    } finally {
      // @ts-expect-error jsdom has no matchMedia of its own
      delete window.matchMedia;
    }
  });

  it('Risk: a missing risk says so', async () => {
    boot('/risks/7d1f3c2a-0000-4000-8000-000000000999');
    expect(await screen.findByText('This risk is not in this workspace')).toBeInTheDocument();
  });

  it('Confirm: lets the user correct an ambiguous currency before importing spend', async () => {
    const names = ['Supplier', 'Annual Spend', 'Currency'];
    const spec = { entity_kind: 'supplier', columns: ['name', 'annual_spend', 'currency'].map(
      (field, i) => ({ field, column: names[i], confidence: 1 }),
    ) };
    const problem = { row_number: 2, column: names[1], value: '142000', message: 'annual spend needs a spend currency' };
    server.use(
      http.get(`${API}/v1/sources/:id`, () => HttpResponse.json({
        ...sourcePending, columns: names.map((name, i) => ({ ...sourcePending.columns[i], name })),
      })),
      http.get(`${API}/v1/sources/:id/mapping`, () => HttpResponse.json({
        suggested: { ...suggestion, spec }, confirmed: null,
        fields: [...fields, { field: 'spend_currency', label: 'Spend currency', kinds: ['supplier'], multi: false }],
      })),
      http.post(`${API}/v1/sources/:id/mapping/preview`, async ({ request }) => {
        const body = await request.json() as typeof spec;
        const corrected = body.columns.some(c => c.column === 'Currency' && c.field === 'spend_currency');
        return HttpResponse.json({ ...preview, problems: corrected ? [] : [problem] });
      }),
    );
    boot(`/sources/${PENDING}/confirm`);
    const side = within(await screen.findByRole('region', { name: 'What happens when you confirm' }));
    const fix = await side.findByRole('button', { name: 'Use “Currency” for annual spend' }, { timeout: 3000 });
    expect(screen.getByLabelText('Read Currency as')).toHaveValue('currency');
    expect(side.getByRole('button', { name: 'Skip those amounts and continue' })).toBeEnabled();
    await userEvent.click(fix);
    expect(screen.getByLabelText('Read Currency as')).toHaveValue('spend_currency');
    await waitFor(() => expect(side.getByRole('button', { name: 'Start monitoring' })).toBeEnabled(), { timeout: 3000 });
    expect(side.queryByText(/annual spend needs a spend currency/)).toBeNull();
  });

  it('Confirm: flags the low-confidence column and confirms the mapping', async () => {
    const box: { body?: { columns: { column: string; field: string }[] } } = {};
    server.use(
      http.post(`${API}/v1/sources/:id/mapping/confirm`, async ({ request }) => {
        box.body = (await request.json()) as never;
        return HttpResponse.json({});
      }),
    );
    boot(`/sources/${PENDING}/confirm`);
    expect(await screen.findByText('6 of 7 columns matched. One needs your choice.')).toBeInTheDocument();
    expect(screen.getByText('Needs you')).toBeInTheDocument();
    expect(screen.getByText('currency from the header: USD')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Read Buyer as'), 'notes');
    expect(await screen.findByText(/All 7 columns are matched/)).toBeInTheDocument();
    const side = screen.getByRole('region', { name: 'What happens when you confirm' });
    expect(await within(side).findByText('8 suppliers from 42 rows')).toBeInTheDocument();
    await userEvent.click(within(side).getByRole('button', { name: 'Start monitoring' }));
    await screen.findByText(/Monitoring started/);
    expect(box.body?.columns).toContainEqual({ column: 'Buyer', field: 'notes' });
    expect(box.body?.columns).toContainEqual({ column: 'Annual spend (USD)', field: 'annual_spend', currency: 'USD' });
    expect(JSON.stringify(box.body)).not.toContain('confidence');
  });

  it('Confirm: names the port codes the map cannot place, once each', async () => {
    // The test gazetteer (tests/setup.ts) has CNYTN, NLRTM and TWKHH.
    const feature = (row: number, ports: string[]) => ({
      type: 'Feature' as const, id: `row:${row}`, geometry: null,
      properties: { kind: 'supplier' as const, name: `Supplier ${row}`, countries: ['CHN'], ports, city: null, place: null, criticality: null, open_risk_count: 0, max_score: null, row_number: row },
    });
    const previewOf = (rows: string[][]) => ({ rows_read: rows.length, problems: [], entities: { type: 'FeatureCollection', truncated: false, features: rows.map((p, i) => feature(i + 2, p)) } });
    server.use(http.post(`${API}/v1/sources/:id/mapping/preview`, () => HttpResponse.json(previewOf([['CNYTN'], ['XXABC', 'NLRTM'], ['YYDEF'], ['XXABC']]))));
    boot(`/sources/${PENDING}/confirm`);
    const side = await screen.findByRole('region', { name: 'What happens when you confirm' });
    expect(await within(side).findByText('2 port codes we cannot place: XXABC, YYDEF.')).toBeInTheDocument();
    expect(within(side).getByText('We will watch 1 country and 4 ports. Nothing else.')).toBeInTheDocument();
  });

  it('Confirm: says nothing about ports when the map has them all', async () => {
    server.use(http.post(`${API}/v1/sources/:id/mapping/preview`, () => HttpResponse.json({
      rows_read: 1, problems: [],
      entities: { type: 'FeatureCollection', truncated: false, features: [{ type: 'Feature', id: 'row:2', geometry: null, properties: { kind: 'supplier', name: 'Supplier 2', countries: ['TWN'], ports: ['TWKHH'], city: null, place: null, criticality: null, open_risk_count: 0, max_score: null, row_number: 2 } }] },
    })));
    boot(`/sources/${PENDING}/confirm`);
    const side = await screen.findByRole('region', { name: 'What happens when you confirm' });
    expect(await within(side).findByText('We will watch 1 country and 1 port. Nothing else.')).toBeInTheDocument();
    expect(within(side).queryByText(/we cannot place/)).not.toBeInTheDocument();
  });

  it('Scenario: shows supplier Via entries even without separate route rows', async () => {
    server.use(
      http.get(`${API}/v1/entities`, () => HttpResponse.json({
        items: [{ ...entities[0], kind: 'supplier', attrs: { chokepoints: ['bab_el_mandeb', 'bab_el_mandeb'] } }],
        next_cursor: null,
      })),
      http.get(`${API}/v1/map/entities`, () => HttpResponse.json({ type: 'FeatureCollection', features: [], truncated: false })),
    );
    boot('/scenarios');
    expect(await screen.findByRole('radio', { name: /Bab el-Mandeb 1 supplier mapped here/ })).toBeInTheDocument();
  });

  it('Scenario: runs the what-if and shows who feels it first', async () => {
    type Sent = { name: string; inputs: { shocks: { type: string; chokepoints?: string[] }[] } };
    const box: { sent?: Sent } = {};
    server.use(
      http.post(`${API}/v1/scenarios`, async ({ request }) => {
        const sent = (box.sent = (await request.json()) as Sent);
        const { scenarioFor } = await import('../fixtures/data');
        return HttpResponse.json(scenarioFor(sent.name, sent.inputs as never), { status: 201 });
      }),
    );
    boot('/scenarios');
    expect(await screen.findByRole('heading', { name: 'Bab el-Mandeb closes' }, { timeout: 5000 })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Run what-if' }));
    expect(await screen.findByText('Who feels it first')).toBeInTheDocument();
    expect(screen.getByText('Yantian to Rotterdam')).toBeInTheDocument();
    // the level names the index shown (73 → High), and the change is its own figure
    expect(document.querySelector('.lvl')).toHaveTextContent(/^High$/);
    expect(screen.getByText('+11 from today')).toBeInTheDocument();
    // headline counts are stories; the index is never above the most exposed entity, shown with it
    expect(screen.getByText('stories touch you, 4 today · 8 risks')).toBeInTheDocument();
    expect(screen.getByText('most exposed: Yantian to Rotterdam, 84 today')).toBeInTheDocument();
    expect(screen.getByText(/inferred from their port/)).toBeInTheDocument();
    expect(box.sent?.inputs.shocks[0]).toMatchObject({ type: 'event', chokepoints: ['bab_el_mandeb'] });
  });

  it('Sources: /sources opens Connect; no step count once a source is live', async () => {
    boot('/sources');
    expect(await screen.findByRole('heading', { name: 'Connect a source' })).toBeInTheDocument();
    expect(await screen.findByText('Connected · live')).toBeInTheDocument();
    expect(screen.queryByText('Step 1 of 3')).not.toBeInTheDocument();
  });

  it('Connect: the step count shows during the first connect flow', async () => {
    server.use(...handlers('new'));
    boot('/connect');
    expect(await screen.findByText('Step 1 of 3')).toBeInTheDocument();
  });

  it('Scenario: a change under one point is shown with a decimal, and old results fall back to risk counts', async () => {
    const { scenarioFor } = await import('../fixtures/data');
    // a result stored before story_count and most_exposed were added
    const s = scenarioFor('Bab el-Mandeb closes', { shocks: [] });
    const r = s.results!;
    const strip = ({ story_count: _s, most_exposed: _m, ...rest }: typeof r.baseline) => rest;
    const old = { ...s, results: { ...r, baseline: { ...strip(r.baseline), portfolio_score: 62.4 }, scenario: { ...strip(r.scenario), portfolio_score: 62.7 } } };
    server.use(
      http.post(`${API}/v1/scenarios`, () => HttpResponse.json(old, { status: 201 })),
      http.get(`${API}/v1/scenarios/:id`, () => HttpResponse.json(old)),
    );
    boot('/scenarios');
    await screen.findByRole('heading', { name: 'Bab el-Mandeb closes' }, { timeout: 5000 });
    await userEvent.click(screen.getByRole('button', { name: 'Run what-if' }));
    expect(await screen.findByText('+0.3 from today')).toBeInTheDocument();
    expect(screen.getByText('62.7')).toBeInTheDocument();
    expect(screen.getByText('risks touch you, 6 today')).toBeInTheDocument();
    expect(screen.getByText('highest score, 81 today')).toBeInTheDocument();
  });

  it('Alerts: five at first, then all of them page by page; a resolved risk says so', async () => {
    const { alerts } = await import('../fixtures/data');
    const make = (i: number) => ({ ...alerts[1], id: `7d1f3c2a-0000-4000-8000-${String(100 + i).padStart(12, '0')}`, title: `Alert ${i}`, read_at: null });
    const first = [{ ...alerts[0], title: 'Sanctions news on chips', read_at: new Date().toISOString(), risk_status: 'resolved' as const }, ...Array.from({ length: 19 }, (_, i) => make(i + 1))];
    const second = Array.from({ length: 3 }, (_, i) => make(i + 20));
    server.use(
      http.get(`${API}/v1/alerts`, ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        return HttpResponse.json(cursor === 'p2' ? { items: second, next_cursor: null, unread_count: 22 } : { items: first, next_cursor: 'p2', unread_count: 22 });
      }),
    );
    boot('/dashboard');
    await userEvent.click(await screen.findByRole('button', { name: 'Account, 22 unread alerts' }));
    const menu = screen.getByRole('menu', { name: 'Account' });
    expect(within(menu).getByText('Alerts · 22 unread')).toBeInTheDocument();
    expect(within(menu).getByText('Sanctions news on chips')).toBeInTheDocument();
    expect(within(menu).getByText(/^Resolved · /)).toBeInTheDocument();
    expect(within(menu).queryByText('Alert 5')).not.toBeInTheDocument();
    await userEvent.click(within(menu).getByRole('button', { name: 'Show all' }));
    expect(within(menu).getByText('Alert 19')).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole('button', { name: 'Load more' }));
    expect(await within(menu).findByText('Alert 22')).toBeInTheDocument();
    expect(within(menu).queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('Connect: tools come from the API', async () => {
    server.use(http.get(`${API}/v1/connections/providers`, () => HttpResponse.json({ items: [{ id: 'google_sheets', name: 'Google Sheets', kind: 'direct', available: false }] })));
    boot('/connect');
    expect(await screen.findByText('Needs setup')).toBeInTheDocument();
    expect(screen.queryByText('Airtable')).not.toBeInTheDocument();
  });
});
