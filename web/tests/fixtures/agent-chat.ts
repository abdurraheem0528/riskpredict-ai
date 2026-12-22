// Test-only data and endpoints (MSW) for the Agent's conversation: the sample company's people, chats, one of
// every card, and a stream that says what it is doing. Everything here is invented.
import { http, HttpResponse } from 'msw';
import type { components } from '../../src/api/schema';
import * as F from './data';
import { briefing, riskCard, scenarioCard, story } from './assistant';

type S = components['schemas'];
const u = (p: string) => `${F.API}${p}`;
const id = (n: number) => `7d1f3c2a-0000-4000-8000-00000a${String(n).padStart(6, '0')}`;
const M = 60_000, H = 60 * M, D = 24 * H;

export const sana: S['User'] = { id: id(1), email: 'sana@kestrel.test', display_name: 'Sana Malik', created_at: F.iso(60 * D) };
export const people: S['AgentPerson'][] = [{ id: sana.id, name: 'Sana Malik' }, { id: id(2), name: 'Bilal Khan' }, { id: id(3), name: 'Omar Farooq' }];

/** The next `weekday` (0 is Monday) at 9:00 here. */
function nextAt(weekday: number): string {
  const d = new Date();
  d.setHours(9, 0, 0, 0);
  do d.setDate(d.getDate() + 1); while ((d.getDay() + 6) % 7 !== weekday);
  return d.toISOString();
}

// --- what the Agent makes ------------------------------------------------------------------------
const ONE_BLANK_PAGE = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 320 180]>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000052 00000 n \n0000000101 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n164\n%%EOF';
export const deck: S['AgentDocument'] = {
  id: id(101), kind: 'board_deck', title: 'Board risk update', note: '', summary: '18 open risks, highest 61 (High)', version: 1, origin: 'chat',
  formats: ['pptx', 'pdf'], as_of: F.iso(2 * M), created_at: F.iso(2 * M), updated_at: F.iso(2 * M),
};
export const brief: S['AgentDocument'] = {
  id: id(102), kind: 'executive_brief', title: 'Weekly risk brief', note: '', summary: '18 open risks, 2 new since last week', version: 3, origin: 'task',
  formats: ['pdf', 'docx', 'pptx'], as_of: F.iso(3 * H), created_at: F.iso(15 * D), updated_at: F.iso(3 * H),
};
const result = (x: Partial<S['AgentResult']>): S['AgentResult'] => ({
  id: id(301), task_id: id(201), task_title: 'Weekly risk brief', status: 'done', headline: 'Weekly risk brief is ready', detail: brief.summary,
  document_id: brief.id, document_version: 3, risk_id: null, due_at: F.iso(3 * H), created_at: F.iso(3 * H), read_at: null, ...x,
});
export const weekly: S['AgentTask'] = {
  id: id(201), title: 'Weekly risk brief', kind: 'report', state: 'active', summary: 'Every Monday at 9:00 am',
  report: { document: 'executive_brief', cadence: 'weekly', time: '09:00', timezone: 'Asia/Karachi', weekday: 0 }, watch: null,
  next_run_at: nextAt(0), unread: 1, last_result: result({}), created_at: F.iso(15 * D), updated_at: F.iso(3 * H),
};
export const formosa: S['AgentTask'] = {
  id: id(202), title: 'Formosa Microcircuits above 60', kind: 'watch', state: 'active', summary: 'When Formosa Microcircuits reaches 60', report: null,
  watch: { target: 'supplier', target_id: id(900), target_name: 'Formosa Microcircuits', threshold: 60, current: 37, above: false, checked_at: F.iso(20 * M) },
  next_run_at: null, unread: 0, last_result: null, created_at: F.iso(4 * D), updated_at: F.iso(20 * M),
};
export const note: S['AgentNote'] = { id: id(401), text: 'Show spend in US dollars.', created_at: F.iso(M) };
const change = (risk: S['Risk'], entity: string, before: number | null, after: number | null, level: S['AssistantLevel'], name: string): S['AgentChange'] => ({ risk_id: risk.id, name, entity, before, after, level });
export const changes: S['AgentChanges'] = {
  since: F.iso(4 * D), text: '1 new risk, 1 went up and 1 went down since Friday', total: 5,
  new: [change(F.risks[1], 'Shenzhen Lumen Optics', null, 45, 'medium', 'Trade policy in China')],
  up: [change(F.risks[0], 'Formosa Microcircuits', 37, 62, 'high', 'Shipping through the Taiwan Strait')],
  down: [change(F.risks[2], 'Pearl River PCB Works', 48, 31, 'low', 'Flood near Guangzhou')],
  closed: [change(F.risks[3], 'Kaohsiung to Rotterdam', 41, null, 'medium', 'Shipping at Kao-Hsiung')],
};

export const cards = {
  document: { kind: 'document', document: deck } satisfies S['AssistantDocumentCard'],
  report: { kind: 'task', task: weekly } satisfies S['AssistantTaskCard'],
  watch: { kind: 'task', task: formosa } satisfies S['AssistantTaskCard'],
  note: { kind: 'note', note, removed: false } satisfies S['AssistantNoteCard'],
  forgotten: { kind: 'note', note: { ...note, id: id(402), text: 'Leave cyber risks out of briefs.' }, removed: true } satisfies S['AssistantNoteCard'],
  changes: { kind: 'changes', changes } satisfies S['AssistantChangesCard'],
  status: {
    kind: 'proposal', action: 'risk_status', state: 'proposed', title: 'Acknowledge Shipping through the Taiwan Strait',
    detail: 'Its status changes from Open to Acknowledged for everyone in Kestrel Components.', confirm_label: 'Acknowledge', done_label: 'Acknowledged',
    link: { label: 'Open risk', to: `/risks/${F.risks[0].id}` },
  } satisfies S['AssistantProposalCard'],
  post: {
    kind: 'proposal', action: 'channel_post', state: 'proposed', title: 'Post to #supply-chain',
    detail: '“This week’s brief is ready. Bilal, please check the Taiwan Strait page.”\nWeekly risk brief is attached. Bilal Khan is asked to approve it.',
    confirm_label: 'Post to #supply-chain', done_label: 'Posted', link: { label: 'Open #supply-chain', to: `/agent?channel=${id(501)}` },
  } satisfies S['AssistantProposalCard'],
  open: { kind: 'open', link: { label: 'Open Risks', to: '/register' } } satisfies S['AssistantOpenCard'],
};

// --- channels and home ---------------------------------------------------------------------------
export const channels: S['AgentChannel'][] = [
  { id: id(501), name: 'supply-chain', visibility: 'workspace', manage: true, people: 3, unread: 2, last_post_at: F.iso(H), created_at: F.iso(20 * D) },
  { id: id(502), name: 'logistics', visibility: 'workspace', manage: false, people: 3, unread: 0, last_post_at: F.iso(2 * D), created_at: F.iso(18 * D) },
  { id: id(503), name: 'leadership', visibility: 'private', manage: true, people: 2, unread: 0, last_post_at: F.iso(6 * D), created_at: F.iso(12 * D) },
];
/** What the Agent says when it is opened (api/agent/opening.py writes the real one). */
export const OPENING: S['AgentHome']['opening'] = {
  messages: ['Good morning, Sana. While you were away, 2 new risks came up and 2 got worse. The one to look at is shipping through the Taiwan Strait: it went from 27 to 37 (Low).',
    'Want me to walk you through it?'],
  replies: ['Walk me through what changed and what needs me', 'Make a board deck'],
  links: [{ text: 'shipping through the Taiwan Strait', to: '/risks/6371ba28-fdd5-5345-b9ef-cd233adb9bf6', kind: 'risk', level: 'low' }],
};
export const home: S['AgentHome'] = {
  mode: 'assist', last_seen_at: F.iso(4 * D), changes, unread: 2, approvals: 1, opening: OPENING,
  results: [result({}), result({ id: id(302), task_id: formosa.id, task_title: formosa.title, headline: 'Formosa Microcircuits reached 62, over your limit of 60', detail: 'Shipping through the Taiwan Strait went up.', document_id: null, document_version: null, risk_id: F.risks[0].id, created_at: F.iso(26 * H) })],
};
export const quietHome: S['AgentHome'] = { mode: 'assist', last_seen_at: null, changes: null, results: [], unread: 0, approvals: 0, opening: OPENING };

// --- chats ---------------------------------------------------------------------------------------
const noFocus: S['AssistantFocus'] = { countries: [], ports: [], chokepoints: [], entity_ids: [], risk_ids: [] };
let n = 0;
const you = (text: string, ago: number, files?: { id: string; name: string }[]): S['AssistantMessage'] => ({ id: id(1000 + ++n), role: 'user', text, created_at: F.iso(ago), ...(files ? { files } : {}) });
const it = (text: string, ago: number, ...list: S['AssistantCard'][]): S['AssistantMessage'] => ({ id: id(1000 + ++n), role: 'assistant', text, created_at: F.iso(ago), cards: list, focus: noFocus, source: 'groq', model: 'gpt-6.2-sol' });

/** A long conversation that used every kind of card. */
export const longChat: S['AssistantChatDetail'] = {
  id: id(701), title: 'Board update and weekly brief', pinned: true, unread: false, folder_id: null, created_at: F.iso(26 * H), updated_at: F.iso(5 * M), files: [],
  messages: [
    you('What changed since Friday?', 26 * H),
    it('One risk is new, one went up and one went down. The Taiwan Strait moved most: shipping through it is now High.', 26 * H, cards.changes),
    you('Make a board deck', 25 * H),
    it('The board deck is ready. It opens with the five highest risks and what each one touches.', 25 * H, cards.document),
    you('Every Monday at 9, make me a short risk brief', 3 * H),
    it('You will get a new version every Monday at 9:00 am. It shows in Tasks.', 3 * H, cards.report),
    you('And tell me when Formosa goes above 60', 3 * H),
    it('I check it every time the data updates.', 3 * H, cards.watch),
    you('Remember that I want spend in US dollars', 2 * H),
    it('I will use US dollars from now on.', 2 * H, cards.note),
    you('Acknowledge the Taiwan Strait risk and share the brief in #supply-chain, Bilal should approve it', 20 * M),
    it('Both are ready for you to confirm. Nothing changes until you do.', 20 * M, cards.status, cards.post),
    you('What is the total on this invoice?', 8 * M, [{ id: id(801), name: 'Pearl River invoice 2291.pdf' }]),
    it('The invoice total is $48,200, due on 15 January. It is for 12,000 four-layer boards.', 8 * M),
    you('Why is Bab el-Mandeb at 61?', 7 * M),
    it('Bab el-Mandeb is High because two recent reports describe attacks on shipping there.', 7 * M, riskCard),
    you('What if the Suez Canal closes?', 6 * M),
    it('Your index would rise, and two routes and one supplier would get worse.', 6 * M, scenarioCard),
    you('Open the risks page', 5 * M),
    it('Here it is.', 5 * M, cards.open),
  ],
};
const summary = (n: number, title: string, ago: number, pinned = false): S['AssistantChat'] => ({ id: id(n), title, pinned, unread: false, folder_id: null, created_at: F.iso(ago), updated_at: F.iso(ago) });
export const chatList: S['AssistantChat'][] = [
  summary(701, longChat.title, 5 * M, true),
  summary(702, 'Supplier review for the audit', 9 * D, true),
  summary(703, 'What if the Suez Canal closes?', 2 * H),
  summary(704, 'Which suppliers does the Taiwan Strait reach?', 1 * D),
  summary(705, 'Why is Pearl River PCB Works at 48?', 2 * D),
  summary(706, 'Compare our three shipping routes to Rotterdam', 4 * D),
  summary(707, 'Which data is late?', 8 * D),
];

/** What the assistant would do with a question: its steps, then its words and cards. */
export function reply(text: string): { steps: [string, string][]; text: string; cards: S['AssistantCard'][]; suggestions: string[] } {
  if (/deck/i.test(text)) return { steps: [['list_risks', 'Checking your open risks'], ['make_document', 'Making the board deck']], text: 'The board deck is ready, from today’s data.', cards: [cards.document], suggestions: ['Share it in #supply-chain', 'Make it a PDF every Friday'] };
  if (/monday/i.test(text)) return { steps: [['schedule_report', 'Setting up the brief']], text: 'You will get one every Monday at 9:00 am.', cards: [cards.report], suggestions: [] };
  if (/changed/i.test(text)) return { steps: [['what_changed', 'Comparing with last Friday']], text: 'One risk is new, one went up and one went down.', cards: [cards.changes], suggestions: ['Why did the Taiwan Strait go up?'] };
  if (/suez/i.test(text)) return { steps: [['run_scenario', 'Working out what would change']], text: 'Your index would rise, and two routes and one supplier would get worse.', cards: [scenarioCard], suggestions: ['Which suppliers are hit first?'] };
  if (/acknowledge/i.test(text)) return { steps: [['find_risk', 'Finding the risk']], text: 'Confirm it below. Nothing changes until you do.', cards: [cards.status], suggestions: [] };
  return { steps: [['list_risks', 'Checking your open risks']], text: 'These are the risks that touch you most.', cards: [{ kind: 'risks', items: F.risks.slice(0, 3).map(story), total: 18, left_out: 0, left_out_by_category: [] }], suggestions: ['What can I do about the first one?'] };
}

type Asked = S['AssistantAsk'];
export type AgentOptions = {
  portalRole?: string;
  role?: S['Role'];
  home?: S['AgentHome'];
  chats?: S['AssistantChat'][];
  /** Milliseconds between two lines of the stream. */
  pace?: number;
  /** What was asked, for a test to read. */
  asked?: Asked[];
};

const missing = () => HttpResponse.json({ type: 'about:blank', title: 'Not found', status: 404, code: 'not_found', detail: 'Not found' }, { status: 404 });

/** The Agent's endpoints with their own state. Put them before the app's own handlers. */
export function agentHandlers(opts: AgentOptions = {}) {
  let chats = [...(opts.chats ?? chatList)];
  let tasks = [weekly, formosa];
  let memory: S['AgentMemory'] = { enabled: true, items: [note] };
  const threads = new Map<string, S['AssistantChatDetail']>([[longChat.id, structuredClone(longChat)]]);
  const role = opts.role ?? 'owner', portalRole = opts.portalRole ?? 'risk_manager';
  const find = (chat: string): S['AssistantChatDetail'] | null => {
    const c = chats.find((x) => x.id === chat);
    if (!c) return null;
    return { ...(threads.get(chat) ?? { messages: [you(c.title, 2 * H), it(reply(c.title).text, 2 * H, ...reply(c.title).cards)], files: [] }), ...c };
  };
  const turn = (q: Asked): S['AssistantTurn'] => {
    opts.asked?.push(q);
    const a = reply(q.text);
    const known = q.chat_id ? find(q.chat_id) : null;
    const chat = known ?? { ...summary(710 + chats.length, q.text.slice(0, 80), 0), messages: [], files: [] };
    const user_message = you(q.text, 0, q.file_ids?.map((f) => ({ id: f, name: 'Pearl River invoice 2291.pdf' })));
    const assistant_message = { ...it(a.text, 0, ...a.cards), suggestions: a.suggestions };
    threads.set(chat.id, { ...chat, messages: [...chat.messages, user_message, assistant_message] });
    if (!known) chats = [{ id: chat.id, title: chat.title, pinned: false, unread: false, folder_id: null, created_at: chat.created_at, updated_at: chat.updated_at }, ...chats];
    return { chat_id: chat.id, user_message, assistant_message };
  };
  return [
    http.get(u('/v1/me'), () => HttpResponse.json({ user: sana, memberships: [{ workspace: F.workspace, role }] })),
    http.get(u('/v1/auth/profile'), () => HttpResponse.json({ user: { ...sana, mfa_enabled: false }, memberships: [{ workspace_id: F.WS, workspace_name: F.workspace.name, role, portal_role: portalRole }] })),
    http.get(u('/v1/assistant/briefing'), () => HttpResponse.json(briefing())),
    http.get(u('/v1/agent/home'), () => HttpResponse.json(opts.home ?? home)),
    http.get(u('/v1/agent/tasks'), () => HttpResponse.json({ items: tasks, unread: tasks.reduce((a, t) => a + t.unread, 0) })),
    http.patch(u('/v1/agent/tasks/:id'), async ({ params, request }) => {
      const body = await request.json() as S['AgentTaskPatch'];
      tasks = tasks.map((t) => (t.id === params.id ? { ...t, ...(body.state ? { state: body.state } : {}) } : t));
      const t = tasks.find((x) => x.id === params.id);
      return t ? HttpResponse.json({ ...t, results: [] }) : missing();
    }),
    http.post(u('/v1/agent/tasks/:id/run'), ({ params }) => HttpResponse.json(
      params.id === formosa.id ? result({ id: id(310), task_id: formosa.id, headline: 'Formosa Microcircuits is at 37, under your limit of 60', detail: null, document_id: null, document_version: null })
        : result({ id: id(311), headline: 'Weekly risk brief is ready, version 4', document_version: 4 }), { status: 201 })),
    http.post(u('/v1/agent/results/read'), () => new HttpResponse(null, { status: 204 })),
    http.get(u('/v1/agent/memory'), () => HttpResponse.json(memory)),
    http.post(u('/v1/agent/memory'), async ({ request }) => {
      const added = { id: id(450 + memory.items.length), text: (await request.json() as { text: string }).text, created_at: F.iso(0) };
      memory = { ...memory, items: [added, ...memory.items] };
      return HttpResponse.json(added, { status: 201 });
    }),
    http.delete(u('/v1/agent/memory/:id'), ({ params }) => {
      memory = { ...memory, items: memory.items.filter((x) => x.id !== params.id) };
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(u('/v1/agent/documents'), () => HttpResponse.json({ items: [deck, brief] })),
    http.get(u('/v1/agent/documents/:id'), ({ params }) => {
      const d = [deck, brief].find((x) => x.id === params.id);
      return d ? HttpResponse.json({ ...d, versions: [{ version: d.version, as_of: d.as_of, created_at: d.created_at, change: 'Made' }], parts: [], add: [], shown: d.version, look_differs: false } satisfies S['AgentDocumentDetail']) : new HttpResponse(null, { status: 404 });
    }),
    http.get(u('/v1/agent/documents/:id/preview'), () => new HttpResponse(ONE_BLANK_PAGE, { headers: { 'Content-Type': 'application/pdf' } })),
    http.get(u('/v1/agent/folders'), () => HttpResponse.json({ items: [] })),
    http.get(u('/v1/agent/channels'), () => HttpResponse.json({ items: channels })),
    http.get(u('/v1/workspaces/:id/members'), () => HttpResponse.json({ items: people.map((p) => ({ user: { ...sana, id: p.id, display_name: p.name }, role: 'editor', joined_at: F.iso(20 * D) })) })),
    http.post(u('/v1/agent/files'), async ({ request }) => {
      const name = new URL(request.url).searchParams.get('file_name')!;
      const file: S['AgentFile'] = { id: id(820 + ++n), name, kind: 'pdf', size_bytes: 48_000, chars: 2_140, partial: false, note: null, chat_id: null, created_at: F.iso(0) };
      return HttpResponse.json(file, { status: 201 });
    }),
    http.delete(u('/v1/agent/files/:id'), () => new HttpResponse(null, { status: 204 })),
    http.get(u('/v1/assistant/chats'), ({ request }) => {
      const at = new URL(request.url).searchParams;
      const q = at.get('q')?.toLowerCase(), pinned = at.get('pinned');
      return HttpResponse.json({ items: chats.filter((c) => (!q || c.title.toLowerCase().includes(q)) && (pinned === null || String(c.pinned) === pinned)), next_cursor: null });
    }),
    http.get(u('/v1/assistant/chats/:id'), ({ params }) => {
      const c = find(String(params.id));
      return c ? HttpResponse.json(c) : missing();
    }),
    http.patch(u('/v1/assistant/chats/:id'), async ({ params, request }) => {
      const body = await request.json() as { title?: string; pinned?: boolean };
      chats = chats.map((c) => (c.id === params.id ? { ...c, ...body } : c));
      return HttpResponse.json(chats.find((c) => c.id === params.id));
    }),
    http.delete(u('/v1/assistant/chats/:id'), ({ params }) => {
      chats = chats.filter((c) => c.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(u('/v1/assistant/messages'), async ({ request }) => HttpResponse.json(turn(await request.json() as Asked), { status: 201 })),
    http.post(u('/v1/assistant/messages/stream'), async ({ request }) => {
      const q = await request.json() as Asked;
      const wait = () => new Promise((r) => setTimeout(r, opts.pace ?? 0));
      const encoder = new TextEncoder();
      return new HttpResponse(new ReadableStream({
        async start(c) {
          const line = (x: unknown) => c.enqueue(encoder.encode(x === null ? '\n' : JSON.stringify(x) + '\n'));
          for (const [step, label] of reply(q.text).steps) {
            line({ type: 'step', step, label });
            await wait();
            line(null);
          }
          line({ type: 'done', turn: turn(q) });
          c.close();
        },
      }), { headers: { 'Content-Type': 'application/x-ndjson' } });
    }),
    http.post(u('/v1/assistant/messages/:message/proposals/:index'), async ({ params, request }) => {
      const { decision } = await request.json() as S['AssistantProposalInput'];
      for (const t of threads.values()) {
        const m = t.messages.find((x) => x.id === params.message);
        const card = m?.cards?.[Number(params.index)];
        if (!m || card?.kind !== 'proposal') continue;
        card.state = decision === 'confirm' ? 'done' : 'dismissed';
        return HttpResponse.json(m);
      }
      return missing();
    }),
  ];
}
