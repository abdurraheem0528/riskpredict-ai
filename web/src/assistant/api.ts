// The assistant's API (docs/contracts/openapi.yaml, `assistant`): the briefing, a question and
// its answer, the chat history, and the workspace's interests. Every number the panel shows
// comes from these cards and fields, never from the reply's text.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import { wsh } from '../api/workspace';
import type { S } from '../api/queries';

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
  return unwrap(
    api.POST('/v1/assistant/messages', {
      params: { header: wsh(ws) },
      body: chatId ? { chat_id: chatId, text } : { text },
      signal,
    }),
  );
}

export function askResearch(ws: string, question: string, chatId: string | null, signal?: AbortSignal): Promise<Turn> {
  return unwrap(api.POST('/v1/assistant/investigations/messages', {
    params: {header: wsh(ws)}, body: {question, ...(chatId ? {chat_id: chatId} : {})}, signal,
  }));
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
