// Test-only assistant fixtures (MSW) for the invented company, in the shapes of the PR #34
// transcript: a briefing, a "why" answer with a risk card, a what-if answer with a scenario
// card, a sources answer, and two stored chats. Numbers come from the fixture risks.
import { http, HttpResponse } from 'msw';
import type { components } from '../../src/api/schema';
import * as F from './data';

type S = components['schemas'];
const u = (p: string) => `${F.API}${p}`;
const H = 3600_000;

export const CATEGORY_NAMES: Record<S['RiskCategory'], string> = {
  natural_hazard: 'natural hazards', logistics: 'shipping and logistics', geopolitical: 'geopolitics', sanctions: 'sanctions',
  trade_policy: 'trade policy', cyber: 'cyber', financial: 'financial', labour: 'labour', other: 'other',
};
const level = (s: number): S['AssistantLevel'] => (s >= 80 ? 'critical' : s >= 60 ? 'high' : s >= 40 ? 'medium' : 'low');

export function story(r: S['Risk']): S['AssistantStory'] {
  return {
    id: r.id, title: r.title, category: r.category, category_name: CATEGORY_NAMES[r.category], score: r.score, level: level(r.score),
    place: r.where?.label ?? r.place ?? null, where: r.where, countries: r.countries, ports: r.ports,
    chokepoint: r.where?.match_type === 'chokepoint' ? r.where.match_value : null,
    entity: { id: r.entity.id, name: r.entity.name, kind: r.entity.kind },
    entity_count: r.story?.entity_count ?? 1, signal_count: r.evidence_count, first_seen_at: r.first_seen_at, last_seen_at: r.last_seen_at,
  };
}
const top = F.risks.slice(0, 3).map(story);
const noFocus: S['AssistantFocus'] = { countries: [], ports: [], chokepoints: [], entity_ids: [], risk_ids: [] };
const routeIds = F.entities.filter((e) => e.kind === 'route').map((e) => e.id);

export const briefing = (interests: S['RiskCategory'][] | null = null): S['AssistantBriefing'] => ({
  headline: '18 risks touch Kestrel Components. 1 is High, 17 Low.',
  text: 'The highest is shipping through Bab el-Mandeb, which puts a $380k delivery from your only microcontroller supplier at risk and reaches 8 routes and 7 suppliers. Next come trade policy in the Netherlands and sanctions in Malaysia.',
  counts: { total: 18, low: 17, medium: 0, high: 1, critical: 0 },
  cards: [{ kind: 'risks', items: top, total: 18, left_out: interests ? 3 : 0, left_out_by_category: interests ? [{ category: 'cyber', name: 'cyber', count: 3 }] : [] }],
  suggestions: ['Why is Bab el-Mandeb at 61?', 'What if Bab el-Mandeb closes for a month?', 'Which data is this from?'],
  interests: { all: interests === null, categories: (interests ?? (Object.keys(CATEGORY_NAMES) as S['RiskCategory'][])).map((c) => ({ category: c, name: CATEGORY_NAMES[c] })) },
  sources: { reports: 3, signals: 0, sheets: [{ id: F.sourceActive.id, name: F.sourceActive.name }] },
  focus: { ...noFocus, chokepoints: ['bab_el_mandeb'], countries: ['NLD', 'MYS'], risk_ids: top.map((s) => s.id) },
  source: 'groq', model: 'llama-3.3-70b-versatile', generated_at: F.iso(2 * 60_000),
});

export const riskCard: S['AssistantRiskCard'] = {
  kind: 'risk',
  risk: {
    ...top[0],
    likelihood: F.risks[0].likelihood, impact: F.risks[0].impact, status: 'open',
    explanation: 'Two reports in two days put attacks on shipping at Bab el-Mandeb, which all eight of your routes to Europe pass.',
    advice: 'Ask your carriers for transit times and surcharges on the detour around the Cape of Good Hope.\nOrder ahead the parts that would run short first if deliveries arrive weeks late.\nCheck which supplier and customer contracts put the cost of late delivery on you.',
    entity: { ...top[0].entity, annual_spend: null, spend_currency: null, criticality: 'high' },
    evidence: [
      { headline: 'Houthis Strike Saudi Ports on Red Sea', source: 'newsdata', published_at: F.iso(6 * H), url: 'https://news.example.test/red-sea', still_in_feeds: true },
      { headline: 'Carriers weigh Red Sea return as attacks continue', source: 'gdelt', published_at: F.iso(30 * H), url: 'https://news.example.test/red-sea-2', still_in_feeds: true },
    ],
  },
};

export const scenarioCard: S['AssistantScenarioCard'] = {
  kind: 'scenario', scenario_id: '7d1f3c2a-0000-4000-8000-0000000005c1', name: 'Bab el-Mandeb closes', status: 'completed', error: null,
  shocks: [{ type: 'event', category: 'logistics', severity: 1, chokepoints: ['bab_el_mandeb'], label: 'Bab el-Mandeb closes' }],
  index: { before: 35.5, after: 44.8 }, stories: { before: 18, after: 19 }, risks: { before: 41, after: 49 },
  changed_risks: 9, entities_worse: 3, entities_worse_by_kind: { route: 2, supplier: 1 },
  top_changes: [
    { risk_id: null, entity_id: F.entities.find((e) => e.name === 'Penang Semicon Assembly')!.id, title: 'Shipping through Bab el-Mandeb', entity_name: 'Penang Semicon Assembly', category: 'logistics', category_name: 'shipping and logistics', before: 57, after: 75, delta: 18, countries: ['MYS'] },
    { risk_id: F.risks[0].id, entity_id: routeIds[0], title: 'Shipping through Bab el-Mandeb', entity_name: 'Busan to Rotterdam', category: 'logistics', category_name: 'shipping and logistics', before: 41, after: 54, delta: 13, countries: ['KOR', 'NLD'] },
    { risk_id: F.risks[0].id, entity_id: routeIds[1], title: 'Shipping through Bab el-Mandeb', entity_name: 'Kaohsiung to Rotterdam', category: 'logistics', category_name: 'shipping and logistics', before: 41, after: 53, delta: 12, countries: ['TWN', 'NLD'] },
  ],
  engine_version: '1.4.0',
};

export const sourcesCard: S['AssistantSourcesCard'] = {
  kind: 'sources',
  sources: [{ id: F.sourceActive.id, name: F.sourceActive.name, kind: 'google_sheet', status: 'active', entity_count: F.sourceActive.entity_count, last_synced_at: F.sourceActive.last_synced_at }],
  feeds: { live: 9, total: 10, line: '9 of 10 feeds live' },
};

/** The answer to a question, by what it asks. */
export function answer(text: string): { text: string; cards: S['AssistantCard'][]; focus: S['AssistantFocus']; suggestions: string[] } {
  if (/what if|close/i.test(text))
    return {
      text: 'If Bab el-Mandeb closes, your index rises and two routes and one supplier get worse. Ships would go round the Cape of Good Hope.',
      cards: [scenarioCard],
      focus: { ...noFocus, chokepoints: ['bab_el_mandeb'], entity_ids: routeIds.slice(0, 2) },
      suggestions: ['Why is Bab el-Mandeb at 61?', 'Which data is this from?'],
    };
  if (/why/i.test(text))
    return {
      text: 'Bab el-Mandeb is High because two recent reports describe attacks on shipping there, and Formosa Microcircuits, your only microcontroller supplier, has a $380k delivery due through it in 10 days.',
      cards: [riskCard],
      focus: { ...noFocus, chokepoints: ['bab_el_mandeb'], entity_ids: routeIds },
      suggestions: ['What if Bab el-Mandeb closes for a month?'],
    };
  if (/data|source|sheet/i.test(text)) return { text: 'This comes from your Suppliers sheet and the live feeds.', cards: [sourcesCard], focus: noFocus, suggestions: [] };
  return { text: 'These are the risks that touch you most.', cards: [{ kind: 'risks', items: top, total: 18, left_out: 0, left_out_by_category: [] }], focus: noFocus, suggestions: [] };
}

const msg = (role: 'user' | 'assistant', id: string, text: string, at: string, extra: Partial<S['AssistantMessage']> = {}): S['AssistantMessage'] => ({
  id, role, text, created_at: at, ...(role === 'assistant' ? { cards: [], focus: noFocus, source: 'groq' as const, model: 'llama-3.3-70b-versatile' } : {}), ...extra,
});
const CHAT_WHY = '7d1f3c2a-0000-4000-8000-0000000c0001';
const CHAT_IF = '7d1f3c2a-0000-4000-8000-0000000c0002';
export const chats: S['AssistantChatDetail'][] = [
  {
    id: CHAT_WHY, title: 'Why is Bab el-Mandeb at 61?', pinned: false, unread: false, folder_id: null, created_at: F.iso(H), updated_at: F.iso(H),
    messages: [
      msg('user', '7d1f3c2a-0000-4000-8000-0000000d0001', 'Why is Bab el-Mandeb at 61?', F.iso(H)),
      msg('assistant', '7d1f3c2a-0000-4000-8000-0000000d0002', answer('why').text, F.iso(H), { cards: answer('why').cards, focus: answer('why').focus }),
    ],
  },
  {
    id: CHAT_IF, title: 'What if Bab el-Mandeb closes for a month?', pinned: false, unread: false, folder_id: null, created_at: F.iso(26 * H), updated_at: F.iso(26 * H),
    messages: [
      msg('user', '7d1f3c2a-0000-4000-8000-0000000d0003', 'What if Bab el-Mandeb closes for a month?', F.iso(26 * H)),
      msg('assistant', '7d1f3c2a-0000-4000-8000-0000000d0004', answer('what if').text, F.iso(26 * H), { cards: answer('what if').cards, focus: answer('what if').focus }),
    ],
  },
];

let n = 0;
/**
 * The assistant's endpoints, and /v1/me with what PATCH /v1/workspaces saved. Each call has its
 * own state: the two stored chats (`chats: false` for none) and the interests.
 */
export function assistantHandlers(opts: { chats?: boolean; role?: S['Role']; slow?: boolean } = {}) {
  let list = opts.chats === false ? [] : chats.map((c) => ({ ...c }));
  let interests: S['RiskCategory'][] | null = F.workspace.interests;
  return [
    http.get(u('/v1/assistant/briefing'), () => HttpResponse.json(briefing(interests))),
    http.post(u('/v1/assistant/messages'), async ({ request }) => {
      const b = (await request.json()) as { chat_id?: string; text: string };
      const a = answer(b.text);
      const chatId = b.chat_id ?? `7d1f3c2a-0000-4000-8000-0000000c${String(100 + ++n).padStart(4, '0')}`;
      const at = new Date().toISOString();
      const turn: S['AssistantTurn'] = {
        chat_id: chatId,
        user_message: msg('user', `7d1f3c2a-0000-4000-8000-0000000e${String(2 * n).padStart(4, '0')}`, b.text, at),
        assistant_message: { ...msg('assistant', `7d1f3c2a-0000-4000-8000-0000000e${String(2 * n + 1).padStart(4, '0')}`, a.text, at, { cards: a.cards, focus: a.focus }), suggestions: a.suggestions },
      };
      return HttpResponse.json(turn, { status: 201 });
    }),
    http.get(u('/v1/assistant/chats'), () => HttpResponse.json({ items: list.map(({ id, title, created_at, updated_at }) => ({ id, title, created_at, updated_at })), next_cursor: null })),
    http.get(u('/v1/assistant/chats/:id'), ({ params }) => {
      const c = list.find((x) => x.id === params.id);
      return c ? HttpResponse.json(c) : HttpResponse.json({ type: 'about:blank', title: 'Not found', status: 404, code: 'not_found', detail: 'Not found' }, { status: 404 });
    }),
    http.delete(u('/v1/assistant/chats/:id'), ({ params }) => {
      list = list.filter((x) => x.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.patch(u('/v1/workspaces/:id'), async ({ request }) => {
      const b = (await request.json()) as { interests?: S['RiskCategory'][] | null };
      if (b.interests !== undefined) interests = b.interests;
      return HttpResponse.json({ ...F.workspace, interests });
    }),
    // The workspace as saved here (the base handlers' /v1/me never changes).
    http.get(u('/v1/me'), () => HttpResponse.json({ user: F.user, memberships: [{ workspace: { ...F.workspace, interests }, role: opts.role ?? 'owner' }] })),
  ];
}
