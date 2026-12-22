// The Agent's API (docs/agent.md; docs/contracts/openapi.yaml, tag `agent`): react-query hooks and calls, all typed
// from the contract. Both the chat and the screens use these, so a change made in one shows in the other.
import { useEffect } from 'react';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, authedFetch, unwrap } from '../../api/client';
import { API_URL } from '../../api/config';
import { problemFrom } from '../../api/errors';
import type { S } from '../../api/queries';
import { wsh } from '../../api/workspace';

export type Doc = S['AgentDocument'];
export type DocDetail = S['AgentDocumentDetail'];
export type DocKind = S['AgentDocumentKind'];
export type Format = S['AgentFormat'];
export type Task = S['AgentTask'];
export type TaskDetail = S['AgentTaskDetail'];
export type TaskInput = S['AgentTaskInput'];
export type TaskPatch = S['AgentTaskPatch'];
export type Report = S['AgentReport'];
export type Watch = S['AgentWatch'];
export type Result = S['AgentResult'];
export type Run = S['AgentRun'];
export type Job = S['AgentJob'];
export type Board = S['AgentBoard'];
export type TeamTask = S['AgentTeamTask'];
export type Updates = S['AgentUpdates'];
export type Home = S['AgentHome'];
export type Changes = S['AgentChanges'];
export type Change = S['AgentChange'];
export type AttachedFile = S['AgentFile'];
export type Note = S['AgentNote'];
export type Memory = S['AgentMemory'];
export type Channel = S['AgentChannel'];
export type ChannelDetail = S['AgentChannelDetail'];
export type ChannelInput = S['AgentChannelInput'];
export type ChannelPatch = S['AgentChannelPatch'];
export type Post = S['AgentPost'];
export type PostInput = S['AgentPostInput'];
export type Person = S['AgentPerson'];

/** The person's time zone, so "Monday at 9" means their 9. */
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const keys = {
  all: (ws: string) => [ws, 'agent'] as const,
  home: (ws: string) => [ws, 'agent', 'home'] as const,
  activity: (ws: string) => [ws, 'agent', 'activity'] as const,
  docs: (ws: string) => [ws, 'agent', 'documents'] as const,
  doc: (ws: string, id: string) => [ws, 'agent', 'documents', id] as const,
  tasks: (ws: string) => [ws, 'agent', 'tasks'] as const,
  board: (ws: string) => [ws, 'agent', 'board'] as const,
  updates: (ws: string) => [ws, 'agent', 'updates'] as const,
  task: (ws: string, id: string) => [ws, 'agent', 'tasks', id] as const,
  memory: (ws: string) => [ws, 'agent', 'memory'] as const,
  channels: (ws: string) => [ws, 'agent', 'channels'] as const,
  channel: (ws: string, id: string) => [ws, 'agent', 'channels', id] as const,
  posts: (ws: string, id: string, thread: string | null = null) => [ws, 'agent', 'channels', id, 'posts', thread] as const,
};
export const agentKeys = keys;

/** After a chat turn: whatever it may have made or changed is fetched again. */
export function refreshAgent(qc: QueryClient, ws: string) {
  return qc.invalidateQueries({ queryKey: keys.all(ws) });
}

const header = (ws: string) => ({ header: wsh(ws) });

// --- home ----------------------------------------------------------------------------------------
export const useAgentHome = (ws: string) => useQuery({
  queryKey: keys.home(ws), staleTime: 5 * 60_000,
  queryFn: () => unwrap(api.GET('/v1/agent/home', { params: { ...header(ws), query: { timezone: timeZone() } } })),
});

/** How much the Agent does by itself: each person's own choice. */
export type Mode = Home['mode'];
export function useSetMode(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (mode: Mode) => unwrap(api.PATCH('/v1/agent/mode', { params: header(ws), body: { mode } })),
    onSuccess: ({ mode }) => qc.setQueryData<Home>(keys.home(ws), (d) => d && { ...d, mode }),
  });
}

/** What the Agent did for this person, newest first. */
export const useActivity = (ws: string) => useInfiniteQuery({
  queryKey: keys.activity(ws),
  initialPageParam: null as string | null,
  queryFn: ({ pageParam }) => unwrap(api.GET('/v1/agent/activity', { params: { ...header(ws), query: { limit: 30, ...(pageParam ? { cursor: pageParam } : {}) } } })),
  getNextPageParam: (last) => last.next_cursor ?? null,
});

// --- documents -----------------------------------------------------------------------------------
export const useDocuments = (ws: string) => useQuery({
  queryKey: keys.docs(ws),
  queryFn: () => unwrap(api.GET('/v1/agent/documents', { params: header(ws) })),
});
export const useDocument = (ws: string, id: string | null, version?: number) => useQuery({
  queryKey: version ? [...keys.doc(ws, id ?? ''), version] : keys.doc(ws, id ?? ''), enabled: !!id,
  queryFn: () => unwrap(api.GET('/v1/agent/documents/{document_id}', { params: { ...header(ws), path: { document_id: id! }, query: version ? { version } : {} } })),
});

/** Changes to one document's parts, one after another: each makes a version. */
export function useDocumentEdits(ws: string, id: string) {
  const qc = useQueryClient();
  const scope = { id: `agent-document-${id}` };
  const onSuccess = (d: S['AgentDocumentChanged']) => {
    qc.setQueryData(keys.doc(ws, id), d);
    void qc.invalidateQueries({ queryKey: keys.docs(ws), predicate: (q) => q.queryHash !== JSON.stringify(keys.doc(ws, id)) });
  };
  const params = { ...header(ws), path: { document_id: id } };
  return {
    change: useMutation({ scope, onSuccess, mutationFn: (changes: S['AgentPartChange'][]) => unwrap(api.POST('/v1/agent/documents/{document_id}/changes', { params, body: { changes } })) }),
    restore: useMutation({ scope, onSuccess, mutationFn: (version: number | null) => unwrap(api.POST('/v1/agent/documents/{document_id}/restore', { params, body: version ? { version } : {} })) }),
  };
}
/** What a heat map, dashboard or email shows. The latest one of a live kind is today's data, looked up again every five
 * minutes while it is seen. */
export type Screen = S['AgentScreen'];
export type Tile = S['AgentTile'];
const screenKey = (ws: string, id: string, version?: number) => [...keys.doc(ws, id), 'screen', version ?? 'now'] as const;
export const useScreen = (ws: string, id: string, version?: number) => useQuery({
  queryKey: screenKey(ws, id, version), refetchInterval: (q) => (q.state.data?.live ? 5 * 60_000 : false), placeholderData: keepPreviousData,
  queryFn: () => unwrap(api.GET('/v1/agent/documents/{document_id}/screen', { params: { ...header(ws), path: { document_id: id }, query: { timezone: timeZone(), ...(version ? { version } : {}) } } })),
});
export const screenFilePath = (id: string, format: 'png' | 'pdf', q: { version?: number; theme?: 'light' | 'dark'; category?: string; country?: string }) =>
  `/v1/agent/documents/${id}/screen/file?${new URLSearchParams(Object.entries({ format, timezone: timeZone(), ...q, version: q.version ? String(q.version) : undefined }).filter((e): e is [string, string] => e[1] !== undefined))}`;
export function useEmailEdit(ws: string, id: string) {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: `agent-document-${id}` },
    mutationFn: (body: { to?: string; subject?: string; body?: string }) => unwrap(api.PATCH('/v1/agent/documents/{document_id}/email', { params: { ...header(ws), path: { document_id: id } }, body })),
    onSuccess: (s) => {
      qc.setQueryData(screenKey(ws, id), s);
      void qc.invalidateQueries({ queryKey: keys.docs(ws), predicate: (q) => !q.queryKey.includes('screen') });
    },
  });
}
export const previewPath = (id: string, version?: number) => `/v1/agent/documents/${id}/preview${version ? `?version=${version}` : ''}`;

// --- the company look and templates --------------------------------------------------------------
export const useLook = (ws: string) => useQuery({
  queryKey: [ws, 'agent-look'],
  queryFn: () => unwrap(api.GET('/v1/agent/look', { params: header(ws) })),
});
export function useLookActions(ws: string) {
  const qc = useQueryClient();
  const onSuccess = () => Promise.all([qc.invalidateQueries({ queryKey: [ws, 'agent-look'] }), qc.invalidateQueries({ queryKey: keys.docs(ws) })]);
  return {
    save: useMutation({ onSuccess, mutationFn: (body: S['AgentLookInput']) => unwrap(api.PUT('/v1/agent/look', { params: header(ws), body })) }),
    remove: useMutation({ onSuccess, mutationFn: () => unwrap(api.DELETE('/v1/agent/look', { params: header(ws) })) }),
  };
}
export const useTemplates = (ws: string) => useQuery({
  queryKey: [ws, 'agent-templates'],
  queryFn: () => unwrap(api.GET('/v1/agent/templates', { params: header(ws) })),
});
export function useTemplateActions(ws: string) {
  const qc = useQueryClient();
  const onSuccess = () => qc.invalidateQueries({ queryKey: [ws, 'agent-templates'] });
  const at = (id: string) => ({ ...header(ws), path: { template_id: id } });
  return {
    save: useMutation({ onSuccess, mutationFn: (body: S['AgentTemplateInput']) => unwrap(api.POST('/v1/agent/templates', { params: header(ws), body })) }),
    update: useMutation({ onSuccess, mutationFn: ({ id, ...body }: { id: string } & S['AgentTemplatePatch']) => unwrap(api.PATCH('/v1/agent/templates/{template_id}', { params: at(id), body })) }),
    remove: useMutation({ onSuccess, mutationFn: (id: string) => unwrap(api.DELETE('/v1/agent/templates/{template_id}', { params: at(id) })) }),
    make: useMutation({
      onSuccess: () => qc.invalidateQueries({ queryKey: keys.docs(ws) }),
      mutationFn: (id: string) => unwrap(api.POST('/v1/agent/templates/{template_id}/document', { params: at(id), body: { timezone: timeZone() } })),
    }),
  };
}
export function useDocumentActions(ws: string) {
  const qc = useQueryClient();
  const onSuccess = () => qc.invalidateQueries({ queryKey: keys.docs(ws) });
  return {
    create: useMutation({ onSuccess, mutationFn: (body: S['AgentDocumentInput']) => unwrap(api.POST('/v1/agent/documents', { params: header(ws), body: { timezone: timeZone(), ...body } })) }),
    refresh: useMutation({ onSuccess, mutationFn: (id: string) => unwrap(api.POST('/v1/agent/documents/{document_id}/refresh', { params: { ...header(ws), path: { document_id: id } } })) }),
    update: useMutation({ onSuccess, mutationFn: ({ id, ...body }: { id: string } & S['AgentDocumentPatch']) => unwrap(api.PATCH('/v1/agent/documents/{document_id}', { params: { ...header(ws), path: { document_id: id } }, body })) }),
    remove: useMutation({ onSuccess, mutationFn: (id: string) => unwrap(api.DELETE('/v1/agent/documents/{document_id}', { params: { ...header(ws), path: { document_id: id } } })) }),
  };
}

/** A file from the API, as a blob and the name the server gave it. */
export async function fetchFile(ws: string, path: string, signal?: AbortSignal): Promise<{ blob: Blob; name: string }> {
  const res = await authedFetch(new Request(new URL(API_URL + path, window.location.origin), { headers: wsh(ws), signal }));
  if (!res.ok) throw await problemFrom(res);
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'RiskPredict';
  return { blob: await res.blob(), name };
}
export const documentPath = (id: string, format: Format, version?: number) => `/v1/agent/documents/${id}/download?format=${format}${version ? `&version=${version}` : ''}`;
export const postDocumentPath = (channel: string, post: string, format: Format) => `/v1/agent/channels/${channel}/posts/${post}/document?format=${format}`;

/** Fetch a file and hand it to the browser to save. */
export async function saveFile(ws: string, path: string) {
  const { blob, name } = await fetchFile(ws, path);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// --- tasks ---------------------------------------------------------------------------------------
/** A run that is in line or working: the page looks again every few seconds. */
const busy = (t: Task | undefined) => t?.run?.state === 'running' || t?.run?.state === 'waiting';
const SOON = 3000;

/** A job runs inside one request, so a page has to send it: each waiting run once, one after another. */
const sent = new Set<string>();
let line: Promise<unknown> = Promise.resolve();
function startWaiting(qc: QueryClient, ws: string, tasks: Task[]) {
  for (const t of tasks) {
    const run = t.run;
    if (run?.state !== 'waiting' || sent.has(run.id)) continue;
    sent.add(run.id);
    line = line.then(async () => {
      const going = api.POST('/v1/agent/tasks/{task_id}/run', { params: { ...header(ws), path: { task_id: t.id }, query: { part: 'waiting' } } });
      setTimeout(() => void refreshAgent(qc, ws), 800); // it has been claimed: show it running
      // Someone else has it, or it was stopped: what the list says next is what happened.
      await going.catch(() => undefined);
      await refreshAgent(qc, ws);
    });
  }
}

export function useTasks(ws: string) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: keys.tasks(ws), refetchInterval: (query) => (query.state.data?.items.some(busy) ? SOON : 5 * 60_000),
    queryFn: () => unwrap(api.GET('/v1/agent/tasks', { params: header(ws) })),
  });
  const items = q.data?.items;
  useEffect(() => {
    if (items) startWaiting(qc, ws, items);
  }, [items, qc, ws]);
  return q;
}
export const useTask = (ws: string, id: string | null) => useQuery({
  queryKey: keys.task(ws, id ?? ''), enabled: !!id, refetchInterval: (query) => (busy(query.state.data) ? SOON : false),
  queryFn: () => unwrap(api.GET('/v1/agent/tasks/{task_id}', { params: { ...header(ws), path: { task_id: id! } } })),
});
/** What waits for this person, and the team's own tasks. */
export const useBoard = (ws: string) => useQuery({
  queryKey: keys.board(ws), refetchInterval: 60_000,
  queryFn: () => unwrap(api.GET('/v1/agent/board', { params: header(ws) })),
});
export function useUpdates(ws: string) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: keys.updates(ws), queryFn: () => unwrap(api.GET('/v1/agent/updates', { params: header(ws) })) });
  const set = useMutation({
    mutationFn: (body: S['AgentUpdatesPatch']) => unwrap(api.PATCH('/v1/agent/updates', { params: header(ws), body })),
    onSuccess: (data) => qc.setQueryData(keys.updates(ws), data),
  });
  return { ...q, set };
}
export function useTaskActions(ws: string) {
  const qc = useQueryClient();
  const onSuccess = () => refreshAgent(qc, ws);
  const at = (id: string) => ({ ...header(ws), path: { task_id: id } });
  return {
    create: useMutation({ onSuccess, mutationFn: (body: TaskInput) => unwrap(api.POST('/v1/agent/tasks', { params: header(ws), body })) }),
    update: useMutation({ onSuccess, mutationFn: ({ id, ...body }: { id: string } & TaskPatch) => unwrap(api.PATCH('/v1/agent/tasks/{task_id}', { params: at(id), body })) }),
    remove: useMutation({ onSuccess, mutationFn: (id: string) => unwrap(api.DELETE('/v1/agent/tasks/{task_id}', { params: at(id) })) }),
    // A job takes a while, and a refusal still changes what the page should say: look again either way.
    run: useMutation({ onSettled: onSuccess, mutationFn: (id: string) => unwrap(api.POST('/v1/agent/tasks/{task_id}/run', { params: at(id) })) }),
    /** Do what the task says now: a watch's "then do this", or a job. `run` is the usual one for the kind. */
    work: useMutation({ onSettled: onSuccess, mutationFn: (id: string) => unwrap(api.POST('/v1/agent/tasks/{task_id}/run', { params: { ...at(id), query: { part: 'work' } } })) }),
    stop: useMutation({ onSettled: onSuccess, mutationFn: (id: string) => unwrap(api.POST('/v1/agent/tasks/{task_id}/stop', { params: at(id) })) }),
    read: useMutation({ onSuccess, mutationFn: (ids?: string[]) => unwrap(api.POST('/v1/agent/results/read', { params: header(ws), body: ids ? { ids } : {} })) }),
  };
}

// --- memory --------------------------------------------------------------------------------------
export const useMemory = (ws: string) => useQuery({
  queryKey: keys.memory(ws),
  queryFn: () => unwrap(api.GET('/v1/agent/memory', { params: header(ws) })),
});
export function useMemoryActions(ws: string) {
  const qc = useQueryClient();
  const onSuccess = () => qc.invalidateQueries({ queryKey: keys.memory(ws) });
  return {
    add: useMutation({ onSuccess, mutationFn: (v: string | S['AgentNoteInput']) => unwrap(api.POST('/v1/agent/memory', { params: header(ws), body: typeof v === 'string' ? { text: v } : v })) }),
    change: useMutation({ onSuccess, mutationFn: ({ id, ...body }: { id: string } & S['AgentNotePatch']) => unwrap(api.PATCH('/v1/agent/memory/{note_id}', { params: { ...header(ws), path: { note_id: id } }, body })) }),
    remove: useMutation({ onSuccess, mutationFn: (id: string) => unwrap(api.DELETE('/v1/agent/memory/{note_id}', { params: { ...header(ws), path: { note_id: id } } })) }),
    enable: useMutation({ onSuccess, mutationFn: (enabled: boolean) => unwrap(api.PATCH('/v1/agent/memory', { params: header(ws), body: { enabled } })) }),
  };
}

// --- files attached to a chat --------------------------------------------------------------------
export const FILE_TYPES = ['pdf', 'docx', 'xlsx', 'pptx', 'csv', 'tsv', 'txt', 'md', 'png', 'jpg', 'jpeg', 'webp'] as const;
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
export async function attachFile(ws: string, file: File, signal?: AbortSignal): Promise<AttachedFile> {
  const headers = new Headers(wsh(ws));
  headers.set('Content-Type', 'application/octet-stream');
  const url = new URL(`${API_URL}/v1/agent/files?file_name=${encodeURIComponent(file.name.slice(-200))}`, window.location.origin);
  const res = await authedFetch(new Request(url, { method: 'POST', headers, body: file, signal }));
  if (!res.ok) throw await problemFrom(res);
  return res.json() as Promise<AttachedFile>;
}
export const detachFile = (ws: string, id: string) => unwrap(api.DELETE('/v1/agent/files/{file_id}', { params: { ...header(ws), path: { file_id: id } } }));

// --- channels ------------------------------------------------------------------------------------
export const useChannels = (ws: string) => useQuery({
  queryKey: keys.channels(ws), refetchInterval: 60_000,
  queryFn: () => unwrap(api.GET('/v1/agent/channels', { params: header(ws) })),
});
export const useChannel = (ws: string, id: string) => useQuery({
  queryKey: keys.channel(ws, id), enabled: !!id,
  queryFn: () => unwrap(api.GET('/v1/agent/channels/{channel_id}', { params: { ...header(ws), path: { channel_id: id } } })),
});
export const usePosts = (ws: string, id: string, thread: string | null = null) => useQuery({
  // While RiskPredict is at work, its answer is looked for every few seconds.
  queryKey: keys.posts(ws, id, thread), refetchInterval: (q) => (q.state.data?.items.some((p) => p.working) ? 3_000 : 20_000),
  queryFn: () => unwrap(api.GET('/v1/agent/channels/{channel_id}/posts', { params: { ...header(ws), path: { channel_id: id }, query: { limit: 100, ...(thread ? { thread } : {}) } } })),
});
export function useChannelActions(ws: string) {
  const qc = useQueryClient();
  const onSuccess = () => qc.invalidateQueries({ queryKey: keys.channels(ws) });
  const at = (id: string) => ({ ...header(ws), path: { channel_id: id } });
  const post = (id: string, postId: string) => ({ ...header(ws), path: { channel_id: id, post_id: postId } });
  return {
    create: useMutation({ onSuccess, mutationFn: (body: ChannelInput) => unwrap(api.POST('/v1/agent/channels', { params: header(ws), body })) }),
    update: useMutation({ onSuccess, mutationFn: ({ id, ...body }: { id: string } & ChannelPatch) => unwrap(api.PATCH('/v1/agent/channels/{channel_id}', { params: at(id), body })) }),
    remove: useMutation({ onSuccess, mutationFn: (id: string) => unwrap(api.DELETE('/v1/agent/channels/{channel_id}', { params: at(id) })) }),
    // Only the counts in the sidebar change, so the posts are not fetched again.
    read: useMutation({ onSuccess: () => qc.invalidateQueries({ queryKey: keys.channels(ws), exact: true }), mutationFn: (id: string) => unwrap(api.POST('/v1/agent/channels/{channel_id}/read', { params: at(id) })) }),
    send: useMutation({ onSuccess, mutationFn: ({ id, ...body }: { id: string } & PostInput) => unwrap(api.POST('/v1/agent/channels/{channel_id}/posts', { params: at(id), body })) }),
    pin: useMutation({ onSuccess, mutationFn: ({ id, postId, pinned }: { id: string; postId: string; pinned: boolean }) => unwrap(api.PATCH('/v1/agent/channels/{channel_id}/posts/{post_id}', { params: post(id, postId), body: { pinned } })) }),
    unsend: useMutation({ onSuccess, mutationFn: ({ id, postId }: { id: string; postId: string }) => unwrap(api.DELETE('/v1/agent/channels/{channel_id}/posts/{post_id}', { params: post(id, postId) })) }),
    decideCard: useMutation({ onSuccess: () => refreshAgent(qc, ws), mutationFn: ({ id, postId, index, decision, items }: { id: string; postId: string; index: number; decision: 'confirm' | 'dismiss'; items?: number[] }) => unwrap(api.POST('/v1/agent/channels/{channel_id}/posts/{post_id}/proposals/{index}', { params: { ...header(ws), path: { channel_id: id, post_id: postId, index } }, body: { decision, ...(items ? { items } : {}) } })) }),
    handOn: useMutation({ onSuccess, mutationFn: ({ id, postId, ...body }: { id: string; postId: string } & S['AgentApproverInput']) => unwrap(api.PATCH('/v1/agent/channels/{channel_id}/posts/{post_id}/approval', { params: post(id, postId), body })) }),
    decide: useMutation({ onSuccess: () => refreshAgent(qc, ws), mutationFn: ({ id, postId, ...body }: { id: string; postId: string } & S['AgentDecisionInput']) => unwrap(api.POST('/v1/agent/channels/{channel_id}/posts/{post_id}/decision', { params: post(id, postId), body })) }),
  };
}

/** The people in the workspace, for pickers. */
export const usePeople = (ws: string) => useQuery({
  queryKey: [ws, 'members'], staleTime: 5 * 60_000,
  queryFn: () => unwrap(api.GET('/v1/workspaces/{workspace_id}/members', { params: { path: { workspace_id: ws } } })),
  select: (d) => d.items.map((m): Person => ({ id: m.user.id, name: m.user.display_name || m.user.email })),
});
