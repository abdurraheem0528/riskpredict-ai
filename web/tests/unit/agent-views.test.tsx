// The Agent's four screens on the invented company (tests/fixtures/agent-views.ts): what each lists and opens,
// what its buttons do, and what it says when there is nothing or something failed.
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeQueryClient } from '../../src/App';
import { __resetAuth, refresh } from '../../src/api/auth';
import { SessionProvider } from '../../src/app/Session';
import { useLocation } from '../../src/lib/router';
import * as agent from '../../src/screens/agent/api';
import { placeOf } from '../../src/screens/agent/place';
import { ChannelView, NewChannelDialog } from '../../src/screens/agent/views/Channel';
import { forgetOutbox } from '../../src/screens/agent/views/channelData';
import { typedName } from '../../src/screens/agent/views/ChannelSheets';
import { DocumentsView } from '../../src/screens/agent/views/Documents';
import { MemoryView } from '../../src/screens/agent/views/Memory';
import { TasksView } from '../../src/screens/agent/views/Tasks';
import { agentViews, BILAL, OMAR, SANA, type Options } from '../fixtures/agent-views';
import { API, WS } from '../fixtures/data';
import { server } from '../setup';

// jsdom cannot draw a PDF; the pages are stood in for.
vi.mock('../../src/screens/agent/views/pdf', () => ({
  openPdf: async () => ({ pages: 2, ratio: async () => 1.3, draw: async () => undefined, text: async (n: number) => `Page ${n} text`, close: () => undefined }),
}));

const ROOM = '7d1f3c2a-0000-4000-9000-000000000601';
const u = (p: string) => `${API}${p}`;
const user = () => userEvent.setup();

function Screen() {
  const { query } = useLocation();
  const place = placeOf(query);
  if (place.at === 'channel') return <ChannelView key={place.id} id={place.id} />;
  if (place.at !== 'view') return null;
  if (place.name === 'tasks') return <TasksView />;
  if (place.name === 'documents') return <DocumentsView />;
  if (place.name === 'memory') return <MemoryView />;
  return <p>All channels</p>;
}

async function show(path: string, opts: Options = {}, ui = <Screen />) {
  const data = agentViews(opts);
  server.use(...data.handlers);
  localStorage.setItem('rp.refresh', 'test-refresh-token');
  localStorage.setItem('rp.workspace', WS);
  __resetAuth();
  await refresh();
  window.history.replaceState(null, '', path);
  const view = render(<QueryClientProvider client={makeQueryClient()}><SessionProvider loading={null} error={() => null} noWorkspace={null}>{ui}</SessionProvider></QueryClientProvider>);
  return { ...data, ...view };
}
const channel = (opts: Options = {}, id = ROOM) => show(`/agent?channel=${id}`, opts);
const posts = () => screen.getByRole('region', { name: /^Posts in/ });
const post = async (text: string | RegExp) => {
  await screen.findByRole('region', { name: /^Posts in/ });
  return (await within(posts()).findByText(text)).closest('article')!;
};
const box = () => screen.getByRole('textbox', { name: /^Message/ });
const fails = () => HttpResponse.json({ title: 'Something went wrong', status: 500, code: 'internal', detail: 'Something went wrong' }, { status: 500 });

beforeEach(() => {
  localStorage.clear();
  forgetOutbox();
});

describe('a channel', () => {
  it('shows posts by day, joins the same person, and puts the Agent’s answer and its card under the question', async () => {
    await channel();
    expect(await screen.findByRole('heading', { level: 1, name: 'supply-chain' })).toBeInTheDocument();
    const days = await within(posts()).findAllByRole('heading', { level: 2 });
    expect(days.map((d) => d.textContent)).toEqual(['Yesterday', 'Today']);
    expect(await post('One page on suppliers is enough.')).toHaveClass('joined');
    const question = await post(/which suppliers ship through Bab el-Mandeb/);
    const answer = await within(question).findByRole('article', { name: /^RiskPredict/ });
    expect(answer).toHaveTextContent('Seven of your suppliers ship through Bab el-Mandeb');
    expect(within(answer).getByRole('link')).toBeInTheDocument(); // the risk card opens the risk
    expect(within(question).queryByRole('button', { name: /repl/ })).not.toBeInTheDocument();
    // another thread stays closed and says how many there are
    expect(within(await post(/Formosa confirmed/)).getByRole('button', { name: '2 replies' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1 pinned post' })).toBeInTheDocument();
  });

  it('is marked read on opening', async () => {
    const data = await channel();
    await waitFor(() => expect(data.channels[0].unread).toBe(0));
  });

  it('shows a shared document with its approval, and the buttons only to the person asked', async () => {
    const save = vi.spyOn(agent, 'saveFile').mockResolvedValue();
    await channel();
    const theirs = await within(await post(/Here is the deck for Wednesday/)).findByRole('group', { name: 'Document: Board risk update, December' });
    expect(theirs).toHaveTextContent('18 open risks, highest 61 (High)');
    // the fixture's data is some minutes old, so just after midnight it is yesterday's
    const made = new Date(Date.now() - 38 * 60_000); // documents[0] in agent-views.ts
    expect(theirs).toHaveTextContent(`Data from ${made.toDateString() === new Date().toDateString() ? 'today' : 'yesterday'} at`);
    expect(theirs).toHaveTextContent('Waiting for Omar Farooq');
    expect(within(theirs).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    await user().click(within(theirs).getByRole('button', { name: 'Download as PowerPoint' }));
    expect(save).toHaveBeenLastCalledWith(WS, expect.stringContaining(`/v1/agent/channels/${ROOM}/posts/`));
    await user().click(within(theirs).getByRole('button', { name: 'Open preview' }));
    const preview = screen.getByRole('dialog', { name: 'Board risk update, December' });
    expect(await within(preview).findByText('1 of 2')).toBeInTheDocument();
    await user().keyboard('{Escape}');

    const mine = await within(await post(/The plan for Bab el-Mandeb/)).findByRole('group', { name: /^Document/ });
    expect(mine).toHaveTextContent('Bilal Khan asks you to approve it.');
    await user().click(within(mine).getByRole('button', { name: 'Approve' }));
    expect(await within(mine).findByText('Approved by Sana Malik')).toBeInTheDocument();
    expect(within(mine).queryByRole('button', { name: 'Send back' })).not.toBeInTheDocument();
    save.mockRestore();
  });

  it('sends a document back with a note', async () => {
    await channel({ me: OMAR });
    const card = await within(await post(/Here is the deck for Wednesday/)).findByRole('group', { name: /^Document/ });
    await user().click(within(card).getByRole('button', { name: 'Send back' }));
    const sheet = screen.getByRole('dialog', { name: 'Send it back?' });
    await user().type(within(sheet).getByRole('textbox', { name: 'Note (optional)' }), 'One supplier is missing.');
    await user().click(within(sheet).getByRole('button', { name: 'Send back' }));
    expect(await within(card).findByText('Sent back by Omar Farooq')).toBeInTheDocument();
    expect(card).toHaveTextContent('“One supplier is missing.”');
  });

  it('posts at once, says the Agent is answering, then shows its answer under the question', async () => {
    const data = await channel({ slow: 300 });
    await post(/Formosa confirmed/);
    await user().type(box(), '@RiskPredict what is our biggest risk?{Enter}');
    expect(box()).toHaveValue('');
    const mine = await post(/what is our biggest risk/);
    expect(within(mine).getByRole('status')).toHaveTextContent('RiskPredict is looking into it');
    expect(await within(posts()).findByText(/Your highest open risk is shipping/, {}, { timeout: 3000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('RiskPredict is looking into it')).not.toBeInTheDocument());
    expect(within(posts()).getAllByText(/what is our biggest risk/)).toHaveLength(1);
    expect(data.posts.filter((p) => p.body.includes('biggest risk?'))).toHaveLength(1);
  });

  it('keeps the words of a post that failed, and sends it on Try again', async () => {
    const data = await channel();
    await post(/Formosa confirmed/);
    server.use(http.post(u('/v1/agent/channels/:id/posts'), () => fails(), { once: true }));
    await user().type(box(), 'The truck left.{Enter}');
    const mine = await post('The truck left.');
    expect(await within(mine).findByRole('alert')).toBeInTheDocument();
    await user().click(within(mine).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(data.posts.filter((p) => p.body === 'The truck left.')).toHaveLength(1));
    await waitFor(() => expect(within(posts()).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument());
    expect(within(posts()).getAllByText('The truck left.')).toHaveLength(1);
  });

  it('offers RiskPredict first and then the people on "@", and breaks the line with Shift and Enter', async () => {
    await channel();
    await post(/Formosa confirmed/);
    await waitFor(() => expect(screen.getByRole('button', { name: /3 people/ })).toBeInTheDocument());
    await user().type(box(), 'Hi @');
    const menu = screen.getByRole('listbox', { name: 'Mention' });
    expect(within(menu).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringMatching(/^RiskPredict/), expect.stringContaining(BILAL.name), expect.stringContaining(OMAR.name)]);
    await user().keyboard('{ArrowDown}{Enter}');
    expect(box()).toHaveValue('Hi @Bilal Khan ');
    expect(screen.queryByRole('listbox', { name: 'Mention' })).not.toBeInTheDocument();
    await user().keyboard('one{Shift>}{Enter}{/Shift}two');
    expect(box()).toHaveValue('Hi @Bilal Khan one\ntwo');
  });

  it('opens a thread beside the channel and replies in it', async () => {
    const data = await channel();
    await user().click(await within(await post(/Formosa confirmed/)).findByRole('button', { name: '2 replies' }));
    const thread = screen.getByRole('region', { name: 'Thread' });
    expect(await within(thread).findByText(/They can fly the first two pallets/)).toBeInTheDocument();
    expect(window.location.search).toContain('thread=');
    await user().type(within(thread).getByRole('textbox', { name: 'Reply in this thread' }), 'Please send the quote.{Enter}');
    await waitFor(() => expect(data.posts.find((p) => p.body === 'Please send the quote.')?.reply_to).toBe(data.posts[0].id));
    expect(await within(thread).findByText('Please send the quote.')).toBeInTheDocument();
    await user().click(within(thread).getByRole('button', { name: 'Close thread' }));
    expect(screen.queryByRole('region', { name: 'Thread' })).not.toBeInTheDocument();
    expect(await within(await post(/Formosa confirmed/)).findByRole('button', { name: '3 replies' })).toBeInTheDocument();
  });

  it('pins any post, and deletes only the person’s own after asking', async () => {
    const data = await channel();
    const bilals = await post(/board meets on Wednesday/);
    await user().click(within(bilals).getByRole('button', { name: /^More for Omar/ }));
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
    await user().click(screen.getByRole('menuitem', { name: 'Pin to channel' }));
    expect(await screen.findByRole('button', { name: '2 pinned posts' })).toBeInTheDocument();

    const mine = await post(/Here is the deck for Wednesday/);
    await user().click(within(mine).getByRole('button', { name: /^More for Sana/ }));
    await user().click(screen.getByRole('menuitem', { name: 'Delete' }));
    const ask = screen.getByRole('alertdialog', { name: 'Delete this post?' });
    expect(ask).toHaveTextContent('Your own document stays.');
    await user().click(within(ask).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(within(posts()).queryByText(/Here is the deck for Wednesday/)).not.toBeInTheDocument());
    expect(data.posts.some((p) => p.body.startsWith('Here is the deck'))).toBe(false);
  });

  it('shares one of the person’s documents and asks someone to approve it', async () => {
    const data = await channel();
    await post(/Formosa confirmed/);
    await user().type(box(), 'For the review.');
    await user().click(screen.getByRole('button', { name: 'Share a document' }));
    const sheet = screen.getByRole('dialog', { name: 'Share a document in #supply-chain' });
    expect(await within(sheet).findByRole('textbox', { name: 'Message' })).toHaveValue('For the review.');
    await user().click(within(sheet).getByRole('button', { name: /^Who approves it/ }));
    await user().click(screen.getByRole('option', { name: /Bilal Khan/ }));
    await user().click(within(sheet).getByRole('button', { name: 'Share' }));
    const mine = await post('For the review.');
    expect(within(mine).getByText('Waiting for Bilal Khan')).toBeInTheDocument();
    expect(box()).toHaveValue('');
    await waitFor(() => expect(data.posts.find((p) => p.body === 'For the review.')?.approval?.approver.name).toBe('Bilal Khan'));
  });

  it('lets its creator rename it, change who is in it and delete it', async () => {
    const data = await channel();
    await post(/Formosa confirmed/);
    const pick = async (name: string) => {
      await user().click(await screen.findByRole('button', { name: 'Options for this channel' }));
      await user().click(screen.getByRole('menuitem', { name }));
    };
    await pick('Name and purpose');
    const rename = screen.getByRole('dialog', { name: 'Name and purpose' });
    const name = within(rename).getByRole('textbox', { name: 'Name' });
    await user().clear(name);
    await user().type(name, 'Logistics');
    await user().click(within(rename).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(data.channels[0].name).toBe('logistics'));
    await pick('Change people');
    const who = screen.getByRole('dialog', { name: /^People in/ });
    await user().click(within(who).getByRole('radio', { name: 'Only some people' }));
    await user().click(await within(who).findByRole('checkbox', { name: /Omar Farooq/ }));
    await user().click(within(who).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(data.channels[0].members.map((m) => m.name)).toEqual([SANA.name, OMAR.name]));
    expect(await screen.findByText(', private')).toBeInTheDocument();
    await pick('Delete channel');
    await user().click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('All channels')).toBeInTheDocument();
    expect(data.channels.some((c) => c.id === ROOM)).toBe(false);
  });

  it('gives no channel menu to anyone else', async () => {
    await channel({ me: BILAL });
    await post(/Formosa confirmed/);
    expect(screen.queryByRole('button', { name: 'Options for this channel' })).not.toBeInTheDocument();
  });

  it('says what an empty channel is for and offers two things to try', async () => {
    await channel({ empty: true }, '7d1f3c2a-0000-4000-9000-000000000603');
    expect(await screen.findByRole('heading', { name: 'Nothing here yet' })).toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: 'Ask about today’s risks' }));
    expect(box()).toHaveValue('@RiskPredict what are our biggest risks today?');
    expect(box()).toHaveFocus();
    await user().click(within(posts()).getByRole('button', { name: 'Share a document' }));
    expect(await screen.findByText('You have no document yet')).toBeInTheDocument();
  });

  it('says so in one sentence when the channel is gone, with a way back', async () => {
    await channel({}, '7d1f3c2a-0000-4000-9000-000000000999');
    expect(await screen.findByText('It may have been deleted, or you are no longer in it.')).toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: 'Show all channels' }));
    expect(await screen.findByText('All channels')).toBeInTheDocument();
  });

  it('says when the posts did not load, and tries again', async () => {
    await show('/agent', {}, <Screen />);
    server.use(http.get(u('/v1/agent/channels/:id/posts'), () => fails()));
    window.history.pushState(null, '', `/agent?channel=${ROOM}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByText('The posts did not load', {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  }, 15_000);

  it('brings in earlier posts when asked', async () => {
    await show('/agent', {});
    server.use(http.get(u('/v1/agent/channels/:id/posts'), ({ request }) => {
      const before = new URL(request.url).searchParams.get('before');
      const one = (id: string, body: string, when: string) => ({ id, channel_id: ROOM, author: BILAL, from_agent: false, mine: false, body, reply_to: null, replies: 0, cards: [], document: null, approval: null, pinned: false, created_at: when });
      return HttpResponse.json(before ? { items: [one('a', 'The older one', '2026-01-01T08:00:00Z')], more: false } : { items: [one('b', 'The newer one', '2026-01-02T08:00:00Z')], more: true });
    }));
    window.history.pushState(null, '', `/agent?channel=${ROOM}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await user().click(await screen.findByRole('button', { name: 'Earlier posts' }));
    expect(await within(posts()).findByText('The older one')).toBeInTheDocument();
    expect(within(posts()).getByText('The newer one')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Earlier posts' })).not.toBeInTheDocument();
  });
});

describe('a new channel', () => {
  it('cleans the name as it is typed', () => {
    expect(typedName('  Board Prep!! ')).toBe('board-prep-');
    expect(typedName('#Supply_chain 2')).toBe('supply-chain-2');
  });

  it('says a taken name under the field, then makes a private one with the people chosen and opens it', async () => {
    const onClose = vi.fn();
    const data = await show('/agent', {}, <NewChannelDialog onClose={onClose} />);
    const sheet = await screen.findByRole('dialog', { name: 'New channel' });
    const name = within(sheet).getByRole('textbox', { name: 'Name' });
    const create = within(sheet).getByRole('button', { name: 'Create' });
    expect(create).toBeDisabled();
    await user().type(name, 'Supply Chain');
    expect(name).toHaveValue('supply-chain');
    await user().click(create);
    await waitFor(() => expect(name).toHaveAccessibleDescription('There is already a channel with that name.'));
    expect(name).toBeInvalid();
    await user().clear(name);
    await user().type(name, 'audit prep');
    await user().click(within(sheet).getByRole('radio', { name: 'Only some people' }));
    await user().click(await within(sheet).findByRole('checkbox', { name: /Bilal Khan/ }));
    await user().click(create);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const made = data.channels.find((c) => c.name === 'audit-prep')!;
    expect(made.visibility).toBe('private');
    expect(made.members.map((m) => m.name)).toEqual([SANA.name, BILAL.name]);
    expect(window.location.search).toBe(`?channel=${made.id}`);
  });
});

describe('Tasks', () => {
  const view = (opts: Options = {}) => show('/agent?view=tasks', opts);

  it('lists what is scheduled and what is watched, and opens one to run, pause and delete it', async () => {
    const data = await view();
    expect(await screen.findByRole('region', { name: 'Scheduled' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Monitoring' })).toBeInTheDocument();
    await user().click(within(screen.getByRole('region', { name: 'Scheduled' })).getByRole('link', { name: /Board deck before the monthly meeting/ }));
    const panel = screen.getByRole('region', { name: 'Task' });
    const before = data.tasks[1].results.length;
    await user().click(await within(panel).findByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(data.tasks[1].results.length).toBe(before + 1));
    await user().click(within(panel).getByRole('button', { name: 'Pause' }));
    expect(await within(panel).findByRole('button', { name: 'Resume' })).toBeInTheDocument();
    await user().click(within(panel).getByRole('button', { name: 'Delete this task' }));
    await user().click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(data.tasks.some((t) => t.title === 'Board deck before the monthly meeting')).toBe(false));
  });

  it('says only what is known about a watched source', async () => {
    await view();
    await user().click(await screen.findByRole('link', { name: /Supplier list goes quiet/ }));
    const panel = screen.getByRole('region', { name: 'Task' });
    expect(await within(panel).findByText('It last updated 3 hours ago. Your limit is 24 hours.')).toBeInTheDocument();
    expect(panel).not.toHaveTextContent('as usual');
  });

  it('offers three ready-made tasks when there are none', async () => {
    const data = await view({ empty: true });
    await user().click(await screen.findByRole('button', { name: 'Add: A brief every Monday' }));
    await waitFor(() => expect(data.tasks).toHaveLength(1));
  });

  it('says when they did not load', async () => {
    await show('/agent', {});
    server.use(http.get(u('/v1/agent/tasks'), () => fails()));
    window.history.pushState(null, '', '/agent?view=tasks');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByText('Your tasks did not load', {}, { timeout: 8000 })).toBeInTheDocument();
  }, 15_000);
});

describe('Documents', () => {
  const view = (opts: Options = {}) => show('/agent?view=documents', opts);

  it('lists them, shows the chosen one’s pages, and renames and deletes it', async () => {
    const data = await view();
    const panel = await screen.findByRole('region', { name: 'Board risk update, December' });
    expect(within(panel).getByRole('heading', { name: 'Board risk update, December' })).toBeInTheDocument();
    expect(await within(panel).findByText('1 of 2')).toBeInTheDocument();
    await user().click(screen.getByRole('link', { name: /Monday executive brief/ }));
    const [brief] = await screen.findAllByRole('region', { name: /Monday executive brief/ });
    await user().click(within(brief).getByRole('button', { name: 'More for this document' }));
    await user().click(screen.getByRole('menuitem', { name: 'Name and note' }));
    const sheet = screen.getByRole('dialog', { name: 'Name and note' });
    await user().clear(within(sheet).getByRole('textbox', { name: 'Name' }));
    await user().type(within(sheet).getByRole('textbox', { name: 'Name' }), 'Weekly brief');
    await user().click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(await within(brief).findByRole('heading', { name: 'Weekly brief' })).toBeInTheDocument();
    await user().click(within(brief).getByRole('button', { name: 'More for this document' }));
    await user().click(screen.getByRole('menuitem', { name: 'Delete' }));
    await user().click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(data.documents.some((d) => d.title === 'Weekly brief')).toBe(false));
  });

  it('shares a document in a channel', async () => {
    const data = await view();
    await user().click(within(await screen.findByRole('region', { name: 'Board risk update, December' })).getByRole('button', { name: 'Share' }));
    const sheet = screen.getByRole('dialog', { name: /^Share “/ });
    await user().click(await within(sheet).findByRole('button', { name: 'Share' }));
    await waitFor(() => expect(data.posts.at(-1)?.document?.title).toBe('Board risk update, December'));
  });

  it('changes a document’s parts by hand, each as one change', async () => {
    const data = await view();
    const panel = await screen.findByRole('region', { name: 'Board risk update, December' });
    await user().click(within(panel).getByRole('radio', { name: 'Edit' }));
    await user().click(await within(panel).findByRole('button', { name: 'Change What to do' }));
    await user().click(screen.getByRole('menuitem', { name: 'Make it shorter' }));
    await waitFor(() => expect(data.changed).toEqual([{ do: 'shorter', part: 'p3' }]));
    await user().click(within(panel).getByRole('button', { name: 'Change Where you stand' }));
    await user().click(screen.getByRole('menuitem', { name: 'Remove' }));
    await user().click(within(panel).getByRole('button', { name: 'Add' }));
    await user().click(screen.getByRole('menuitem', { name: 'Suppliers side by side' }));
    await waitFor(() => expect(data.changed.slice(1)).toEqual([{ do: 'remove', part: 'p2' }, { do: 'add', add: 'compare' }]));
  });

  it('offers every kind when there is none, and makes the one chosen', async () => {
    const data = await view({ empty: true });
    await user().click(await screen.findByRole('button', { name: /^Board deck/ }));
    await waitFor(() => expect(data.documents).toHaveLength(1));
  });

  it('says when they did not load', async () => {
    await show('/agent', {});
    server.use(http.get(u('/v1/agent/documents'), () => fails()));
    window.history.pushState(null, '', '/agent?view=documents');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByText('Your documents did not load', {}, { timeout: 8000 })).toBeInTheDocument();
  }, 15_000);
});

describe('Memory', () => {
  const view = (opts: Options = {}) => show('/agent?view=memory', opts);

  it('adds a note, removes one with Undo, and can be switched off', async () => {
    const data = await view();
    await screen.findByRole('list', { name: 'Notes' });
    await user().type(screen.getByRole('textbox', { name: 'Something to remember' }), 'We close on Fridays.{Enter}');
    await waitFor(() => expect(data.memory().items[0].text).toBe('We close on Fridays.'));
    await user().click(await screen.findByRole('button', { name: 'Remove: Keep briefs to one page.' }));
    await user().click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(data.memory().items.some((n) => n.text === 'Keep briefs to one page.')).toBe(true));
    await user().click(screen.getByRole('switch', { name: 'Use my memory' }));
    await waitFor(() => expect(data.memory().enabled).toBe(false));
  });

  it('suggests what to add when there is nothing', async () => {
    await view({ empty: true });
    await user().click(await screen.findByRole('button', { name: 'Keep briefs to one page' }));
    expect(screen.getByRole('textbox', { name: 'Something to remember' })).toHaveValue('Keep briefs to one page');
  });

  it('says when the notes did not load', async () => {
    await show('/agent', {});
    server.use(http.get(u('/v1/agent/memory'), async () => { await delay(1); return fails(); }));
    window.history.pushState(null, '', '/agent?view=memory');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByText('Your notes did not load', {}, { timeout: 8000 })).toBeInTheDocument();
  }, 15_000);
});
