// Test-only fixtures for the Agent's screens (Tasks, Documents, Memory, Channels): an in-memory
// copy of what docs/contracts/openapi.yaml promises for /v1/agent, for the invented company.
// Every name and figure is made up. `agentViews()` gives fresh state each time.
import { OPENING } from './agent-chat';
import { delay, http, HttpResponse } from 'msw';
import type { components } from '../../src/api/schema';
import * as F from './data';
import { story } from './assistant';

type S = components['schemas'];
type Doc = S['AgentDocument'];
type Detail = S['AgentTaskDetail'];
type Post = S['AgentPost'];
const u = (p: string) => `${F.API}${p}`;
const MIN = 60_000, H = 60 * MIN, D = 24 * H;
const uid = (n: number) => `7d1f3c2a-0000-4000-9000-${String(n).padStart(12, '0')}`;
const problem = (status: number, code: string, detail: string, errors?: { field: string; message: string }[]) =>
  HttpResponse.json({ type: 'about:blank', title: detail, status, code, detail, ...(errors ? { errors } : {}) }, { status, headers: { 'Content-Type': 'application/problem+json' } });

export const SANA: S['AgentPerson'] = { id: uid(1), name: 'Sana Malik' };
export const BILAL: S['AgentPerson'] = { id: uid(2), name: 'Bilal Khan' };
export const OMAR: S['AgentPerson'] = { id: uid(3), name: 'Omar Farooq' };
const FORMATS: Record<S['AgentDocumentKind'], S['AgentFormat'][]> = {
  board_deck: ['pptx', 'pdf'], executive_brief: ['pdf', 'docx', 'pptx', 'xlsx'], risk_register: ['xlsx', 'csv', 'pdf'], supplier_report: ['pdf', 'xlsx', 'docx'],
  mitigation_plan: ['docx', 'pdf', 'xlsx'], compliance_report: ['pdf', 'xlsx', 'docx'], scenario_report: ['pdf', 'pptx', 'xlsx'],
  continuity_plan: ['docx', 'pdf'], incident_playbook: ['pdf', 'docx'], supplier_comparison: ['xlsx'], financial_exposure: ['xlsx'], research_report: ['pdf', 'docx'],
  risk_heatmap: ['png', 'pdf'], dashboard: ['pdf'], supplier_email: ['docx'],
};
const TITLES: Record<S['AgentDocumentKind'], string> = {
  board_deck: 'Board risk update', executive_brief: 'Executive brief', risk_register: 'Risk register', supplier_report: 'Supplier report',
  mitigation_plan: 'Mitigation plan', compliance_report: 'Compliance report', scenario_report: 'Scenario report',
  continuity_plan: 'Business continuity plan', incident_playbook: 'Incident response playbook', supplier_comparison: 'Supplier comparison', financial_exposure: 'Financial exposure', research_report: 'Research report', risk_heatmap: 'Risk heat map', dashboard: 'Dashboard', supplier_email: 'Email to Formosa Microcircuits',
};
const SUMMARY: Record<S['AgentDocumentKind'], string> = {
  board_deck: '18 open risks, highest 61 (High)', executive_brief: '18 open risks, highest 61 (High)', risk_register: '18 open risks across 8 suppliers',
  supplier_report: '8 suppliers, $15.4M a year', mitigation_plan: '5 risks with a plan', compliance_report: 'Index 82%, 6 open gaps', scenario_report: '3 what-ifs',
  continuity_plan: '8 suppliers, 3 your only source', incident_playbook: 'Sanctions in China, score 61 (High)', supplier_comparison: '3 suppliers side by side', financial_exposure: '$9.1M of $15.4M yearly spend reached', research_report: '5 findings from 6 sources',
  risk_heatmap: '18 open risks, highest 61 (High)', dashboard: '18 open risks, highest 61 (High)', supplier_email: 'To Formosa Microcircuits: Your delivery',
};

export type Options = {
  /** The clock the sample data hangs from. */
  now?: number;
  /** Nothing made yet, in every view. */
  empty?: boolean;
  /** Who is signed in; Omar is an executive with view-only access. */
  me?: S['AgentPerson'];
  role?: S['Role'];
  portalRole?: string;
  /** Milliseconds before a document, a run or the Agent's answer is ready. */
  slow?: number;
  /** The file behind a download. */
  file?: (kind: S['AgentDocumentKind'], format: S['AgentFormat']) => ArrayBuffer | Promise<ArrayBuffer>;
};

export function agentViews(opts: Options = {}) {
  const now = opts.now ?? Date.now();
  const me = opts.me ?? SANA;
  const slow = opts.slow ?? 0;
  const iso = (ago: number) => new Date(now - ago).toISOString();
  /** `days` from today at a wall-clock time. */
  const at = (days: number, h: number, m = 0) => {
    const d = new Date(now);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, h, m).toISOString();
  };
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  let seq = 500;
  const next = () => uid(++seq);

  // --- documents ---------------------------------------------------------------------------------
  const doc = (n: number, kind: Doc['kind'], origin: Doc['origin'], version: number, updated: string, title = TITLES[kind], note = ''): Doc =>
    ({ id: uid(n), kind, title, note, summary: SUMMARY[kind], version, origin, formats: FORMATS[kind], as_of: updated, created_at: iso(20 * D), updated_at: updated });
  const documents: Doc[] = opts.empty ? [] : [
    doc(101, 'board_deck', 'chat', 2, iso(38 * MIN), 'Board risk update, December', 'For the 23 December meeting. Omar presents it.'),
    doc(102, 'executive_brief', 'task', 4, at(-1, 9), 'Monday executive brief'),
    doc(103, 'supplier_report', 'form', 1, at(-3, 16, 20), 'Supplier report for the review'),
    doc(104, 'risk_register', 'chat', 3, at(-6, 11, 5)),
    doc(105, 'mitigation_plan', 'chat', 1, at(-12, 10, 40)),
  ];
  const versions = (d: Doc) => Array.from({ length: d.version }, (_, i) => {
    const t = i === 0 ? d.as_of : new Date(new Date(d.as_of).getTime() - i * 7 * D).toISOString();
    return { version: d.version - i, as_of: t, created_at: t, change: i === d.version - 1 ? 'Made' : 'Updated' };
  });
  const part = (id: string, type: S['AgentPartType'], name: string, number: number): S['AgentPart'] => ({
    id, type, name, number, last: number, heading: name, removed: false, empty: false, rows: null, detail: null,
    can_shorten: type === 'actions', can_fill: false, text: null, title: null, fixed: type === 'cover',
  });
  const parts = [part('p1', 'cover', 'Cover', 1), part('p2', 'stand', 'Where you stand', 2), part('p3', 'actions', 'What to do', 3)];
  const detail = (d: Doc): S['AgentDocumentDetail'] => ({ ...d, versions: versions(d), parts, add: [{ type: 'compare', name: 'Suppliers side by side' }], shown: d.version, look_differs: false });

  // --- tasks -------------------------------------------------------------------------------------
  const result = (id: string, task: string, title: string, headline: string, when: string, extra: Partial<S['AgentResult']> = {}): S['AgentResult'] =>
    ({ id, task_id: task, task_title: title, status: 'done', headline, detail: null, document_id: null, document_version: null, risk_id: null, due_at: when, created_at: when, read_at: when, ...extra });
  const task = (n: number, title: string, summary: string, extra: Partial<Detail>): Detail =>
    ({ id: uid(n), title, kind: 'report', state: 'active', summary, report: null, watch: null, next_run_at: null, unread: 0, last_result: null, created_at: iso(30 * D), updated_at: iso(D), results: [], ...extra });
  const brief = (i: number, line: string, read: boolean) =>
    result(uid(310 + i), uid(201), 'Monday executive brief', line, at(-1 - 7 * i, 9), { document_id: uid(102), document_version: 4 - i, read_at: read ? at(-1 - 7 * i, 10) : null });
  const report = (r: Partial<S['AgentReport']>): S['AgentReport'] => ({ document: 'executive_brief', cadence: 'weekly', time: '09:00', timezone: tz, weekday: null, month_day: null, date: null, ...r });
  const watch = (w: Partial<S['AgentWatch']>): S['AgentWatch'] =>
    ({ target: 'any_risk', target_id: null, target_name: null, threshold: 60, stale_hours: null, current: 61, above: true, checked_at: iso(12 * MIN), ...w });
  const nextWeekday = (day: number) => ((day - ((new Date(now).getDay() + 6) % 7) + 6) % 7) + 1;
  const strait = F.risks[0]; // shipping through Bab el-Mandeb, 61 (High)
  const tasks: Detail[] = opts.empty ? [] : [
    task(201, 'Monday executive brief', 'Every Monday at 9:00 am', {
      report: report({ weekday: 0 }), next_run_at: at(nextWeekday(0), 9), unread: 1,
      results: [brief(0, '18 open risks, highest 61 (High). 2 new since last Monday.', false), brief(1, '16 open risks, highest 58 (Medium). Nothing new.', true),
        brief(2, '16 open risks, highest 55 (Medium). 1 went down.', true), brief(3, '17 open risks, highest 57 (Medium).', true)],
    }),
    task(202, 'Board deck before the monthly meeting', 'Monthly on the 1st at 8:00 am', {
      report: report({ document: 'board_deck', cadence: 'monthly', month_day: 1, time: '08:00' }), next_run_at: at(10, 8),
      results: [result(uid(320), uid(202), 'Board deck before the monthly meeting', '15 open risks, highest 54 (Medium).', at(-21, 8), { document_id: uid(101), document_version: 1 })],
    }),
    task(203, 'Any risk at 60', 'When any risk reaches 60', {
      kind: 'watch', watch: watch({}), unread: 1,
      results: [result(uid(330), uid(203), 'Any risk at 60', 'Shipping through Bab el-Mandeb reached 61 (High), over your limit of 60.', iso(3 * H), { risk_id: strait.id, read_at: null })],
    }),
    task(204, 'Haiphong Cable & Harness at 60', 'When Haiphong Cable & Harness reaches 60', {
      kind: 'watch', watch: watch({ target: 'supplier', target_id: F.entities[7].id, target_name: 'Haiphong Cable & Harness', current: 45, above: false }),
    }),
    task(205, 'Supplier list goes quiet', 'When Suppliers has not updated for 24 hours', {
      kind: 'watch', watch: watch({ target: 'source', target_id: F.sourceActive.id, target_name: 'Suppliers', threshold: null, stale_hours: 24, current: 3, above: false }),
    }),
    task(206, 'Daily risk register', 'Every weekday at 7:30 am', {
      state: 'paused', report: report({ document: 'risk_register', cadence: 'weekdays', time: '07:30' }),
      results: [result(uid(340), uid(206), 'Daily risk register', '16 open risks across 8 suppliers.', at(-9, 7, 30), { document_id: uid(104), document_version: 2 })],
    }),
  ];
  for (const t of tasks) t.last_result = t.results[0] ?? null;
  const listed = ({ results: _, ...t }: Detail): S['AgentTask'] => t;
  const summaryOf = (b: { report?: S['AgentReport'] | null; watch?: S['AgentWatch'] | null }) => {
    const hour = (t: string) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };
    if (b.watch) return b.watch.target === 'source' ? `When ${b.watch.target_name} has not updated for ${b.watch.stale_hours} hours` : `When ${b.watch.target === 'any_risk' ? 'any risk' : b.watch.target_name} reaches ${b.watch.threshold}`;
    const r = b.report!;
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    return `${{ daily: 'Every day', weekdays: 'Every weekday', weekly: `Every ${days[r.weekday ?? 0]}`, monthly: `Monthly on the ${r.month_day}`, once: `On ${r.date}` }[r.cadence]} at ${hour(r.time)}`;
  };
  const named = (w: S['AgentWatch']): S['AgentWatch'] => {
    const name = w.target === 'source' ? F.sourceActive.name : (F.entities.find((e) => e.id === w.target_id)?.name ?? F.risks.find((r) => r.id === w.target_id)?.title ?? null);
    const score = w.target === 'any_risk' ? 61 : Math.round(F.entities.find((e) => e.id === w.target_id)?.max_score ?? F.risks.find((r) => r.id === w.target_id)?.score ?? 0);
    return { ...w, target_name: name, current: w.target === 'source' ? 3 : score, above: w.target !== 'source' && score >= (w.threshold ?? 60), checked_at: iso(0) };
  };

  // --- memory ------------------------------------------------------------------------------------
  let memory: S['AgentMemory'] = {
    enabled: true,
    items: opts.empty ? [] : [
      { id: uid(401), text: 'Show spend in US dollars.', created_at: iso(2 * H) },
      { id: uid(402), text: 'Formosa Microcircuits is our most important supplier. Put it first when it has an open risk.', created_at: at(-1, 15) },
      { id: uid(403), text: 'Our financial year starts in April.', created_at: at(-9, 9, 30) },
      { id: uid(404), text: 'Keep briefs to one page.', created_at: at(-16, 12) },
    ],
  };

  // --- channels ----------------------------------------------------------------------------------
  const everyone = [SANA, BILAL, OMAR];
  type Room = S['AgentChannelDetail'];
  const room = (n: number, name: string, visibility: Room['visibility'], members: S['AgentPerson'][], unread = 0, manage = true): Room =>
    ({ id: uid(n), name, visibility, manage, people: members.length, unread, last_post_at: iso(H), created_at: iso(40 * D), members, pinned: [] });
  const channels: Room[] = opts.empty
    ? [room(603, 'logistics', 'workspace', everyone)]
    : [room(601, 'supply-chain', 'workspace', everyone, 2, me.id === SANA.id), room(602, 'board-prep', 'private', [SANA, OMAR]), room(603, 'logistics', 'workspace', everyone)];
  const post = (n: number, author: S['AgentPerson'], body: string, when: string, extra: Partial<Post> = {}): Post =>
    ({ id: uid(n), channel_id: uid(601), author, from_agent: false, mine: author.id === me.id, body, reply_to: null, replies: 0, cards: [], document: null, approval: null, pinned: false, created_at: when, ...extra });
  const shared = (d: Doc): S['AgentSharedDocument'] => ({ kind: d.kind, title: d.title, note: d.note, summary: d.summary, version: d.version, formats: d.formats, as_of: d.as_of });
  const lib = (n: number) => documents.find((d) => d.id === uid(n))!;
  const approval = (approver: S['AgentPerson'], status: S['AgentApproval']['status'] = 'pending', note: string | null = null, decided: string | null = null): S['AgentApproval'] =>
    ({ approver, status, note, decided_at: decided, can_decide: status === 'pending' && approver.id === me.id });
  const oneRisk: S['AssistantCard'] = { kind: 'risks', items: F.risks.slice(0, 1).map(story), total: 1, left_out: 0, left_out_by_category: [] };
  const posts: Post[] = opts.empty ? [] : [
    post(701, BILAL, 'Formosa confirmed the 23 December delivery is on the water. They still expect it at Kaohsiung on time.', at(-1, 9, 12), { replies: 2, pinned: true }),
    post(702, SANA, 'Good. Can you ask what they would do if Bab el-Mandeb closes for a month?', at(-1, 9, 15), { reply_to: uid(701) }),
    post(703, BILAL, 'Asked. They can fly the first two pallets from Taoyuan. I will post the quote here.', at(-1, 11, 40), { reply_to: uid(701) }),
    post(704, OMAR, 'The board meets on Wednesday. I need the deck by tomorrow evening.', at(-1, 16, 2)),
    post(705, OMAR, 'One page on suppliers is enough.', at(-1, 16, 3)),
    post(706, BILAL, '@RiskPredict which suppliers ship through Bab el-Mandeb, and how much do we spend with them?', at(0, 9, 4), { replies: 1 }),
    post(707, BILAL, 'Seven of your suppliers ship through Bab el-Mandeb. You spend the most with Formosa Microcircuits, $4.2M a year, and Pearl River PCB Works, $3.1M a year. Formosa is your only source of microcontrollers.', at(0, 9, 5), { from_agent: true, reply_to: uid(706), cards: [oneRisk] }),
    post(708, SANA, 'Here is the deck for Wednesday. Omar, please check the supplier slide.', at(0, 9, 20), { document: shared(lib(101)), approval: approval(OMAR) }),
    post(709, BILAL, 'The plan for Bab el-Mandeb, with who does what.', at(0, 9, 31), { document: shared(lib(105)), approval: approval(SANA) }),
  ];
  for (const c of channels) c.pinned = posts.filter((p) => p.channel_id === c.id && p.pinned);
  const roomRow = ({ members: _m, pinned: _p, ...c }: Room): S['AgentChannel'] => c;
  const find = <T extends { id: string }>(list: T[], id: unknown) => list.find((x) => x.id === id);
  const gone = () => problem(404, 'not_found', 'Not found');
  const pdf = async (d: { kind: Doc['kind']; title: string }, format: S['AgentFormat']) => new HttpResponse(await (opts.file?.(d.kind, format) ?? new TextEncoder().encode('%PDF-1.4 sample').buffer), {
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${d.title} - Kestrel Components.${format}"`, 'Access-Control-Expose-Headers': 'Content-Disposition' },
  });

  const handlers = [
    // who is signed in, and the people and data the pickers offer
    http.get(u('/v1/me'), () => HttpResponse.json({
      user: { id: me.id, email: `${me.name.split(' ')[0].toLowerCase()}@kestrel.test`, display_name: me.name, created_at: iso(60 * D) }, memberships: [{ workspace: F.workspace, role: opts.role ?? 'owner' }],
    })),
    http.get(u('/v1/workspaces/:id/members'), () => HttpResponse.json({
      items: everyone.map((p, i) => ({ user: { id: p.id, email: `${p.name.split(' ')[0].toLowerCase()}@kestrel.test`, display_name: p.name, created_at: iso(60 * D) }, role: (['owner', 'editor', 'viewer'] as const)[i], created_at: iso(60 * D) })),
    })),
    http.get(u('/v1/entities'), ({ request }) => {
      const kind = new URL(request.url).searchParams.get('kind');
      return HttpResponse.json({ items: F.entities.filter((e) => !kind || e.kind === kind), next_cursor: null });
    }),

    http.get(u('/v1/agent/home'), () => HttpResponse.json({ mode: 'assist', last_seen_at: iso(D), changes: null, results: [], unread: tasks.reduce((n, t) => n + t.unread, 0), approvals: 1, opening: OPENING} satisfies S['AgentHome'])),

    http.get(u('/v1/agent/documents'), () => HttpResponse.json({ items: [...documents].sort((a, b) => b.updated_at.localeCompare(a.updated_at)) })),
    http.post(u('/v1/agent/documents'), async ({ request }) => {
      const b = (await request.json()) as S['AgentDocumentInput'];
      await delay(slow);
      const d: Doc = { ...doc(0, b.kind, 'form', 1, iso(0), b.title ?? TITLES[b.kind], b.note ?? ''), id: next(), created_at: iso(0) };
      documents.push(d);
      return HttpResponse.json(d, { status: 201 });
    }),
    http.get(u('/v1/agent/documents/:id'), ({ params }) => {
      const d = find(documents, params.id);
      return d ? HttpResponse.json(detail(d)) : gone();
    }),
    http.patch(u('/v1/agent/documents/:id'), async ({ params, request }) => {
      const d = find(documents, params.id);
      if (!d) return gone();
      Object.assign(d, await request.json(), { version: d.version + 1 });
      return HttpResponse.json(d);
    }),
    http.delete(u('/v1/agent/documents/:id'), ({ params }) => {
      documents.splice(documents.findIndex((d) => d.id === params.id), 1);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(u('/v1/agent/documents/:id/refresh'), async ({ params }) => {
      const d = find(documents, params.id);
      if (!d) return gone();
      await delay(slow);
      Object.assign(d, { version: d.version + 1, as_of: iso(0), updated_at: iso(0) });
      return HttpResponse.json(d);
    }),
    http.post(u('/v1/agent/documents/:id/changes'), async ({ params, request }) => {
      const d = find(documents, params.id);
      if (!d) return gone();
      const { changes } = (await request.json()) as S['AgentDocumentChanges'];
      changed.push(...changes);
      Object.assign(d, { version: d.version + 1 });
      return HttpResponse.json({ ...detail(d), done: ['Changed'], not_done: [] } satisfies S['AgentDocumentChanged']);
    }),
    http.get(u('/v1/agent/documents/:id/preview'), ({ params }) => {
      const d = find(documents, params.id);
      return d ? pdf(d, 'pdf') : gone();
    }),
    http.get(u('/v1/agent/templates'), () => HttpResponse.json({ items: [] } satisfies S['AgentTemplateList'])),
    http.get(u('/v1/agent/documents/:id/download'), ({ params, request }) => {
      const d = find(documents, params.id);
      return d ? pdf(d, new URL(request.url).searchParams.get('format') as S['AgentFormat']) : gone();
    }),

    http.get(u('/v1/agent/board'), () => HttpResponse.json({ approvals: { proposals: [], documents: [] }, team: { items: [], total: 0, overdue: 0 }, mode: 'assist' } satisfies S['AgentBoard'])),
    http.get(u('/v1/agent/updates'), () => HttpResponse.json({ critical: 'now', high: 'now', medium: 'daily', low: 'never' } satisfies S['AgentUpdates'])),
    http.get(u('/v1/agent/tasks'), () => HttpResponse.json({ items: tasks.map(listed), unread: tasks.reduce((n, t) => n + t.unread, 0) } satisfies S['AgentTaskList'])),
    http.post(u('/v1/agent/tasks'), async ({ request }) => {
      const b = (await request.json()) as S['AgentTaskInput'];
      const w = b.watch ? named(b.watch) : null;
      const summary = summaryOf({ report: b.report, watch: w });
      const t = task(0, b.title ?? (b.report ? TITLES[b.report.document] : summary.replace('When ', '').replace(' reaches', ' at').replace(/^./, (c) => c.toUpperCase())), summary, {
        id: next(), kind: b.watch ? 'watch' : 'report', report: b.report ?? null, watch: w, next_run_at: b.report ? at(nextWeekday(b.report.weekday ?? 0), 9) : null, created_at: iso(0), updated_at: iso(0),
      });
      tasks.push(t);
      return HttpResponse.json(listed(t), { status: 201 });
    }),
    http.get(u('/v1/agent/tasks/:id'), ({ params }) => {
      const t = find(tasks, params.id);
      return t ? HttpResponse.json(t) : gone();
    }),
    http.patch(u('/v1/agent/tasks/:id'), async ({ params, request }) => {
      const t = find(tasks, params.id);
      if (!t) return gone();
      const b = (await request.json()) as S['AgentTaskPatch'];
      if (b.watch) b.watch = named(b.watch);
      Object.assign(t, b);
      t.summary = summaryOf(t);
      if (b.state) t.next_run_at = b.state === 'active' && t.report ? at(1, 7, 30) : null;
      return HttpResponse.json(listed(t));
    }),
    http.delete(u('/v1/agent/tasks/:id'), ({ params }) => {
      tasks.splice(tasks.findIndex((t) => t.id === params.id), 1);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(u('/v1/agent/tasks/:id/run'), async ({ params }) => {
      const t = find(tasks, params.id);
      if (!t) return gone();
      await delay(slow);
      const r = result(next(), t.id, t.title, t.kind === 'report' ? '18 open risks, highest 61 (High). Nothing new since this morning.' : t.watch?.target === 'source' ? `${t.watch.target_name} updated 3 hours ago, within your limit of ${t.watch.stale_hours} hours.`
          : `${t.watch?.target_name ?? 'The highest risk'} is at ${t.watch?.current}, ${t.watch?.above ? 'over' : 'under'} your limit of ${t.watch?.threshold}.`, iso(0),
        { read_at: null, ...(t.kind === 'report' ? { document_id: t.results[0]?.document_id ?? uid(102), document_version: (t.results[0]?.document_version ?? 0) + 1 } : {}) });
      t.results.unshift(r);
      t.last_result = r;
      t.unread += 1;
      return HttpResponse.json(r, { status: 201 });
    }),
    http.post(u('/v1/agent/results/read'), async ({ request }) => {
      const { ids } = (await request.json()) as S['AgentReadInput'];
      for (const t of tasks) {
        t.results = t.results.map((r) => (!ids || ids.includes(r.id) ? { ...r, read_at: r.read_at ?? iso(0) } : r));
        t.unread = t.results.filter((r) => !r.read_at).length;
        t.last_result = t.results[0] ?? null;
      }
      return new HttpResponse(null, { status: 204 });
    }),

    http.get(u('/v1/agent/memory'), () => HttpResponse.json(memory)),
    http.post(u('/v1/agent/memory'), async ({ request }) => {
      const n: S['AgentNote'] = { id: next(), text: ((await request.json()) as S['AgentNoteInput']).text, created_at: iso(0) };
      if (memory.items.some((x) => x.text.toLowerCase() === n.text.toLowerCase())) return problem(409, 'conflict', 'That is already remembered.');
      memory = { ...memory, items: [n, ...memory.items] };
      return HttpResponse.json(n, { status: 201 });
    }),
    http.patch(u('/v1/agent/memory'), async ({ request }) => {
      memory = { ...memory, ...((await request.json()) as S['AgentMemoryPatch']) };
      return HttpResponse.json(memory);
    }),
    http.delete(u('/v1/agent/memory/:id'), ({ params }) => {
      memory = { ...memory, items: memory.items.filter((n) => n.id !== params.id) };
      return new HttpResponse(null, { status: 204 });
    }),

    http.get(u('/v1/agent/channels'), () => HttpResponse.json({ items: channels.map(roomRow) })),
    http.post(u('/v1/agent/channels'), async ({ request }) => {
      const b = (await request.json()) as S['AgentChannelInput'];
      if (channels.some((c) => c.name === b.name)) return problem(409, 'conflict', 'There is already a channel with that name.');
      const c: Room = { ...room(0, b.name, b.visibility, b.visibility === 'workspace' ? everyone : everyone.filter((p) => p.id === me.id || b.member_ids?.includes(p.id))), id: next(), last_post_at: null, created_at: iso(0) };
      channels.push(c);
      return HttpResponse.json(roomRow(c), { status: 201 });
    }),
    http.get(u('/v1/agent/channels/:id'), ({ params }) => {
      const c = find(channels, params.id);
      if (c) c.pinned = posts.filter((p) => p.channel_id === c.id && p.pinned).reverse();
      return c ? HttpResponse.json(c) : gone();
    }),
    http.patch(u('/v1/agent/channels/:id'), async ({ params, request }) => {
      const c = find(channels, params.id);
      if (!c) return gone();
      const b = (await request.json()) as S['AgentChannelPatch'];
      if (b.name) c.name = b.name;
      if (b.visibility) c.visibility = b.visibility;
      c.members = c.visibility === 'workspace' ? everyone : everyone.filter((p) => p.id === me.id || (b.member_ids ?? c.members.map((m) => m.id)).includes(p.id));
      c.people = c.members.length;
      return HttpResponse.json(roomRow(c));
    }),
    http.delete(u('/v1/agent/channels/:id'), ({ params }) => {
      channels.splice(channels.findIndex((c) => c.id === params.id), 1);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(u('/v1/agent/channels/:id/read'), ({ params }) => {
      const c = find(channels, params.id);
      if (c) c.unread = 0;
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(u('/v1/agent/channels/:id/posts'), ({ params, request }) => {
      const q = new URL(request.url).searchParams;
      const thread = q.get('thread');
      const before = q.get('before');
      const limit = Number(q.get('limit') ?? 50);
      // As the server does: the list holds the posts that start a thread, a thread holds its first post and the replies.
      const all = posts.filter((p) => p.channel_id === params.id && (thread ? p.id === thread || p.reply_to === thread : !p.reply_to));
      const upTo = before ? all.slice(0, all.findIndex((p) => p.id === before)) : all;
      return HttpResponse.json({ items: upTo.slice(-limit), more: upTo.length > limit } satisfies S['AgentPostList']);
    }),
    http.post(u('/v1/agent/channels/:id/posts'), async ({ params, request }) => {
      const b = (await request.json()) as S['AgentPostInput'];
      const channel_id = String(params.id);
      const d = b.document_id ? find(documents, b.document_id) : null;
      const who = everyone.find((p) => p.id === b.approver_id);
      const mine = { ...post(0, me, b.body ?? '', iso(0), { document: d ? shared(d) : null, approval: who ? approval(who) : null, reply_to: b.reply_to ?? null }), id: next(), channel_id };
      posts.push(mine);
      const parent = b.reply_to ? find(posts, b.reply_to) : null;
      if (parent) parent.replies += 1;
      let reply: Post | null = null;
      if (/@riskpredict\b/i.test(b.body ?? '')) {
        await delay(slow);
        reply = { ...post(0, me, 'Your highest open risk is shipping through Bab el-Mandeb, at 61 (High). It reaches 8 routes and 7 suppliers.', iso(0), { from_agent: true, reply_to: b.reply_to ?? mine.id, cards: [oneRisk] }), id: next(), channel_id };
        posts.push(reply);
        (parent ?? mine).replies += 1; // the answer is a reply in the thread of the question (api/agent/channels.py)
      }
      return HttpResponse.json({ post: mine, reply } satisfies S['AgentPosted'], { status: 201 });
    }),
    http.patch(u('/v1/agent/channels/:id/posts/:post'), async ({ params, request }) => {
      const p = find(posts, params.post);
      if (!p) return gone();
      p.pinned = ((await request.json()) as S['AgentPostPatch']).pinned;
      return HttpResponse.json(p);
    }),
    http.delete(u('/v1/agent/channels/:id/posts/:post'), ({ params }) => {
      posts.splice(posts.findIndex((p) => p.id === params.post), 1);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(u('/v1/agent/channels/:id/posts/:post/decision'), async ({ params, request }) => {
      const p = find(posts, params.post);
      const b = (await request.json()) as S['AgentDecisionInput'];
      if (!p?.approval) return gone();
      if (p.approval.status !== 'pending') return problem(409, 'conflict', 'This has already been decided.');
      p.approval = { ...p.approval, status: b.decision, note: b.note ?? null, decided_at: iso(0), can_decide: false };
      return HttpResponse.json(p);
    }),
    http.get(u('/v1/agent/channels/:id/posts/:post/document'), ({ params, request }) => {
      const p = find(posts, params.post);
      return p?.document ? pdf(p.document, new URL(request.url).searchParams.get('format') as S['AgentFormat']) : gone();
    }),
  ];
  const changed: S['AgentPartChange'][] = [];
  return { handlers, changed, documents, tasks, channels, posts, memory: () => memory };
}
