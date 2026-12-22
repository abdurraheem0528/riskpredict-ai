// The person's chats as lists (the sidebar, the search) and what can be done to one: rename, pin, delete.
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { api, unwrap } from '../../api/client';
import { wsh } from '../../api/workspace';
import { deleteChat, getChat, type Chat, type ChatDetail } from '../../assistant/api';

type Page = { items: Chat[]; next_cursor?: string | null };
type Filter = { pinned?: boolean; q?: string };
export const chatsKey = (ws: string) => [ws, 'chats'] as const;
export const threadKey = (ws: string, id: string) => [ws, 'chat', id] as const;

/** Newest first. `q` looks in titles and messages. */
export function useChatList(ws: string, filter: Filter, enabled = true) {
  return useInfiniteQuery({
    queryKey: [...chatsKey(ws), filter],
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const { q, ...rest } = filter; // the API refuses an empty search: with nothing typed, these are the recent chats
      return unwrap(api.GET('/v1/assistant/chats', {
        params: { header: wsh(ws), query: { limit: filter.pinned ? 50 : 20, ...rest, ...(q ? { q } : {}), ...(pageParam ? { cursor: pageParam } : {}) } }, signal,
      }));
    },
    getNextPageParam: (page: Page) => page.next_cursor ?? null,
    placeholderData: filter.q === undefined ? undefined : (before) => before, // while typing, the last matches stay
  });
}

export const useThread = (ws: string, id: string | null) => useQuery({
  queryKey: threadKey(ws, id ?? ''), enabled: !!id, retry: false,
  queryFn: ({ signal }) => getChat(ws, id!, signal),
});

export function useChatActions(ws: string) {
  const qc = useQueryClient();
  const again = () => qc.invalidateQueries({ queryKey: chatsKey(ws) });
  const update = async (id: string, patch: { title?: string; pinned?: boolean }) => {
    const chat = await unwrap(api.PATCH('/v1/assistant/chats/{chat_id}', { params: { header: wsh(ws), path: { chat_id: id } }, body: patch }));
    qc.setQueriesData<InfiniteData<Page>>({ queryKey: chatsKey(ws) }, (d) => d && {
      ...d, pages: d.pages.map((p) => ({ ...p, items: p.items.map((c) => (c.id === id ? { ...c, title: chat.title, pinned: chat.pinned } : c)) })),
    });
    qc.setQueryData<ChatDetail>(threadKey(ws, id), (d) => d && { ...d, title: chat.title, pinned: chat.pinned });
    void again();
  };
  return {
    rename: (id: string, title: string) => update(id, { title }),
    pin: (id: string, pinned: boolean) => update(id, { pinned }),
    remove: async (id: string) => {
      await deleteChat(ws, id);
      qc.removeQueries({ queryKey: threadKey(ws, id) });
      void again();
    },
  };
}
