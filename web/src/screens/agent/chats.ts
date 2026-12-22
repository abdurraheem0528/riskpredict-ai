// The person's chats as lists (the sidebar, the search) and what can be done to one: rename, pin, delete.
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { api, unwrap } from '../../api/client';
import { wsh } from '../../api/workspace';
import { deleteChat, getChat, type Chat, type ChatDetail } from '../../assistant/api';
import { saveFile } from './api';

type Page = { items: Chat[]; next_cursor?: string | null };
type Filter = { pinned?: boolean; q?: string; unread?: boolean; folder_id?: string };
export const chatsKey = (ws: string) => [ws, 'chats'] as const;
export const threadKey = (ws: string, id: string) => [ws, 'chat', id] as const;

export const foldersKey = (ws: string) => [ws, 'chat-folders'] as const;

/** Newest first. `q` looks in titles and messages. */
export function useChatList(ws: string, filter: Filter, enabled = true) {
  return useInfiniteQuery({
    queryKey: [...chatsKey(ws), filter],
    enabled,
    refetchInterval: filter.unread ? 60_000 : false, // a chat the Agent began comes in by itself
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

export const useFolders = (ws: string) => useQuery({
  queryKey: foldersKey(ws),
  queryFn: ({ signal }) => unwrap(api.GET('/v1/agent/folders', { params: { header: wsh(ws) }, signal })),
});

/** The chat as a file, saved by the browser. */
export const exportChat = (ws: string, id: string, format: 'pdf' | 'docx' | 'txt') =>
  saveFile(ws, `/v1/agent/chats/${id}/export?format=${format}&timezone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`);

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
  const moved = () => Promise.all([again(), qc.invalidateQueries({ queryKey: foldersKey(ws) })]);
  const header = { header: wsh(ws) };
  return {
    addFolder: async (name: string) => {
      const folder = await unwrap(api.POST('/v1/agent/folders', { params: header, body: { name } }));
      await moved();
      return folder;
    },
    renameFolder: async (id: string, name: string) => {
      await unwrap(api.PATCH('/v1/agent/folders/{folder_id}', { params: { ...header, path: { folder_id: id } }, body: { name } }));
      await moved();
    },
    removeFolder: async (id: string) => {
      await unwrap(api.DELETE('/v1/agent/folders/{folder_id}', { params: { ...header, path: { folder_id: id } } }));
      await moved();
    },
    move: async (id: string, folder_id: string | null) => {
      await unwrap(api.PATCH('/v1/assistant/chats/{chat_id}', { params: { ...header, path: { chat_id: id } }, body: { folder_id } }));
      await moved();
    },
    branch: async (id: string, message_id?: string) => {
      const chat = await unwrap(api.POST('/v1/agent/chats/{chat_id}/branch', { params: { ...header, path: { chat_id: id } }, body: message_id ? { message_id } : {} }));
      await moved();
      return chat;
    },
    share: (id: string, channel_id: string, message_id?: string) =>
      unwrap(api.POST('/v1/agent/chats/{chat_id}/share', { params: { ...header, path: { chat_id: id } }, body: { channel_id, ...(message_id ? { message_id } : {}) } })),
    rename: (id: string, title: string) => update(id, { title }),
    pin: (id: string, pinned: boolean) => update(id, { pinned }),
    remove: async (id: string) => {
      await deleteChat(ws, id);
      qc.removeQueries({ queryKey: threadKey(ws, id) });
      void again();
    },
  };
}
