// The assistant's API (docs/contracts/openapi.yaml, `assistant`): the briefing, a question and
// its answer, the chat history, and the workspace's interests. Every number the panel shows
// comes from these cards and fields, never from the reply's text.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, authedFetch, unwrap } from '../api/client';
import { API_URL } from '../api/config';
import { ApiError, problemFrom } from '../api/errors';
import { wsh } from '../api/workspace';
import type { S } from '../api/queries';
import { refreshAgent, timeZone } from '../screens/agent/api';

export type Briefing = S['AssistantBriefing'];
export type Message = S['AssistantMessage'];
export type Turn = S['AssistantTurn'];
export type Card = S['AssistantCard'];
export type RisksCard = S['AssistantRisksCard'];
export type RiskCard = S['AssistantRiskCard'];
export type ScenarioCard = S['AssistantScenarioCard'];
export type SourcesCard = S['AssistantSourcesCard'];
export type WebCard = S['AssistantWebCard'];
export type Story = S['AssistantStory'];
export type Focus = S['AssistantFocus'];
export type Chat = S['AssistantChat'];
export type ChatDetail = S['AssistantChatDetail'];
export type Category = S['RiskCategory'];
export type Question = S['AssistantAsk'];
/** What the assistant is doing right now, in words. */
export type Step = { step: string; label: string };

export const MAX_TEXT = 1000;

export function useBriefing(ws: string) {
  return useQuery({
    queryKey: [ws, 'briefing'],
    queryFn: () => unwrap(api.GET('/v1/assistant/briefing', { params: { header: wsh(ws) } })),
    staleTime: 5 * 60_000,
  });
}

/** Ask: no `chatId` starts a new chat. `signal` cancels it (a new chat while it is pending). */
export function ask(ws: string, text: string, chatId: string | null, signal?: AbortSignal): Promise<Turn> {
  return askWhole(ws, { ...(chatId ? { chat_id: chatId } : {}), text, timezone: timeZone() }, signal);
}

/** The whole turn in one response. */
export function askWhole(ws: string, question: Question, signal?: AbortSignal): Promise<Turn> {
  return unwrap(api.POST('/v1/assistant/messages', { params: { header: wsh(ws) }, body: question, signal }));
}

/** The connection broke after the assistant had started: it may have finished, so asking again could do it twice. */
export class StreamCut extends Error {
  constructor() {
    super('The connection was lost before the answer arrived.');
    this.name = 'StreamCut';
  }
}

/**
 * The same question with its steps as they happen: one JSON object per line, blank lines to keep the
 * connection open, and the whole saved turn last. If no line ever arrives (a proxy that cannot stream, an API without
 * the endpoint), it is asked the plain way; once a line has arrived it never is, because the work may already be done.
 */
export async function askStream(ws: string, question: Question, { signal, onStep }: { signal: AbortSignal; onStep: (s: Step) => void }): Promise<Turn> {
  const headers = new Headers({ ...wsh(ws), 'Content-Type': 'application/json', Accept: 'application/x-ndjson' });
  const url = new URL(`${API_URL}/v1/assistant/messages/stream`, window.location.origin);
  let started = false;
  const whole = () => askWhole(ws, question, signal);
  let res: Response;
  try {
    res = await authedFetch(new Request(url, { method: 'POST', headers, body: JSON.stringify(question), signal }));
  } catch (e) {
    if (signal.aborted || (e instanceof ApiError && e.code !== 'network')) throw e;
    return whole();
  }
  if (!res.ok) {
    const problem = await problemFrom(res);
    // An answer from the assistant (busy, too many questions, not a valid question) stands. Anything else means the
    // endpoint itself is not there or could not start.
    if (problem.detail && ![404, 405, 500, 502, 504].includes(res.status)) throw problem;
    return whole();
  }
  if (!res.body) return whole();
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  const read = (line: string): Turn | null => {
    if (!line.trim()) return null;
    const x = JSON.parse(line) as S['AssistantStreamLine'];
    started = true;
    if (x.type === 'done' && x.turn) return x.turn;
    if (x.type === 'error') throw new ApiError(x.problem?.status ?? 500, x.problem ?? {});
    if (x.type === 'step' && x.label) onStep({ step: x.step ?? '', label: x.label });
    return null;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      rest += value ?? '';
      const lines = rest.split('\n');
      rest = done ? '' : lines.pop()!;
      for (const line of lines) {
        const turn = read(line);
        if (turn) return turn;
      }
      if (done) break;
    }
  } catch (e) {
    if (signal.aborted || e instanceof ApiError) throw e;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  if (signal.aborted) throw signal.reason;
  if (started) throw new StreamCut();
  return whole();
}

/** Confirm or turn down a change the assistant proposed; the message comes back with its cards as they are now. */
export function decideProposal(ws: string, message: string, index: number, decision: S['AssistantProposalInput']['decision'], items?: number[]): Promise<Message> {
  return unwrap(api.POST('/v1/assistant/messages/{message_id}/proposals/{index}', {
    params: { header: wsh(ws), path: { message_id: message, index } }, body: { decision, ...(items ? { items } : {}) },
  }));
}

/** After a turn or a confirmed change. A changed risk shows all over the workspace; the rest only in the Agent's lists. */
export function refreshAfter(qc: QueryClient, ws: string, { risks }: { risks: boolean }) {
  return risks ? qc.invalidateQueries({ queryKey: [ws] }) : refreshAgent(qc, ws);
}

export function useChats(ws: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: [ws, 'chats'],
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      unwrap(api.GET('/v1/assistant/chats', { params: { header: wsh(ws), query: { limit: 20, ...(pageParam ? { cursor: pageParam } : {}) } } })),
    getNextPageParam: (last) => last.next_cursor ?? null,
  });
}

export function getChat(ws: string, id: string, signal?: AbortSignal): Promise<ChatDetail> {
  return unwrap(api.GET('/v1/assistant/chats/{chat_id}', { params: { header: wsh(ws), path: { chat_id: id } }, signal }));
}

export function deleteChat(ws: string, id: string): Promise<unknown> {
  return unwrap(api.DELETE('/v1/assistant/chats/{chat_id}', { params: { header: wsh(ws), path: { chat_id: id } } }));
}

/** Save what the workspace watches (`null`: everything), then refetch the briefing. */
export function useSaveInterests(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (interests: Category[] | null) =>
      unwrap(api.PATCH('/v1/workspaces/{workspace_id}', { params: { path: { workspace_id: ws } }, body: { interests } })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['me'] });
      void qc.invalidateQueries({ queryKey: [ws, 'briefing'] });
    },
  });
}
