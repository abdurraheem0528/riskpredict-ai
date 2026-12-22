// What a channel's screen keeps and fetches beside the shared hooks (../api.ts): the posts older than the
// latest hundred, the Agent's answers that belong under their questions, and what is being sent. What is
// being sent, and what was typed and not sent, outlive the screen, so going elsewhere loses neither.
import { useSyncExternalStore } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { api, unwrap } from '../../../api/client';
import { wsh } from '../../../api/workspace';
import { agentKeys, useChannelActions, type Doc, type Person, type Post, type PostInput } from '../api';

/** The same test as the server's (api/agent/channels.py). */
const MENTION = /(^|[^\w.+-])@riskpredict\b/i;
export const asksAgent = (body: string) => MENTION.test(body);
/** A short yes may be answering what RiskPredict offered, so it is waited on too. */
const YES = /^\W*(yes|yeah|yep|yup|sure|ok(ay)?|go ahead|please do|do it|go for it|sounds good)\b/i;
export const mayAskAgent = (body: string) => MENTION.test(body) || YES.test(body);

type List = { items: Post[]; more: boolean };
export const fetchPosts = (ws: string, id: string, query: { thread?: string; before?: string }): Promise<List> =>
  unwrap(api.GET('/v1/agent/channels/{channel_id}/posts', { params: { header: wsh(ws), path: { channel_id: id }, query: { limit: 100, ...query } } }));

/** `pages` hundreds of posts before `edge`, oldest first. */
export async function fetchEarlier(ws: string, id: string, edge: string, pages: number): Promise<List> {
  let items: Post[] = [];
  let more = true;
  for (let i = 0, before = edge; i < pages && more; i++) {
    const page = await fetchPosts(ws, id, { before });
    items = [...page.items, ...items];
    more = page.more && page.items.length > 0;
    before = page.items[0]?.id;
  }
  return { items, more };
}

/** The Agent's answer to the question that starts a thread: its first one for the person who asked. */
export const answerTo = (root: Post, thread: Post[] | undefined) =>
  thread?.find((p) => p.from_agent && p.reply_to === root.id && p.author.id === root.author.id);

/** More questions than this in view, and the oldest show their replies as a count instead. */
const ANSWERS_SHOWN = 20;
/** The answers to show under their questions, by the question's id. */
export function useAnswers(ws: string, id: string, roots: Post[]): Map<string, Post> {
  const asked = roots.filter((p) => !p.from_agent && p.replies > 0 && mayAskAgent(p.body)).slice(-ANSWERS_SHOWN);
  const threads = useQueries({
    queries: asked.map((root) => ({
      queryKey: agentKeys.posts(ws, id, root.id),
      queryFn: () => fetchPosts(ws, id, { thread: root.id }),
      staleTime: 60_000,
      // Once the answer is here it does not change on its own.
      refetchInterval: (q: { state: { data?: List } }) => {
        const found = answerTo(root, q.state.data?.items);
        return found ? (found.working ? 3_000 : (false as const)) : 20_000;
      },
    })),
  });
  const out = new Map<string, Post>();
  asked.forEach((root, i) => {
    const found = answerTo(root, threads[i]?.data?.items);
    if (found) out.set(root.id, found);
  });
  return out;
}

// --- what is being sent ------------------------------------------------------------------------------------
export type Outgoing = {
  key: string; body: string; replyTo: string | null; doc: Doc | null; approver: Person | null;
  /** When it was sent, and the posts that were already there then: how its saved copy is told apart. */
  at: number; known: ReadonlySet<string>; error: unknown;
};
let outbox = new Map<string, Outgoing[]>();
const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
const NONE: Outgoing[] = [];
const set = (scope: string, change: (list: Outgoing[]) => Outgoing[]) => {
  outbox = new Map(outbox).set(scope, change(outbox.get(scope) ?? NONE));
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => { listeners.delete(l); };
};
export const draftOf = (key: string) => drafts.get(key) ?? '';
export const keepDraft = (key: string, text: string) => { if (text) drafts.set(key, text); else drafts.delete(key); };
/** For tests. */
export const forgetOutbox = () => { outbox = new Map(); drafts.clear(); };

/** The saved post that an outgoing one became, if it is among `posts`. */
export function savedAs(o: Outgoing, posts: Post[]): Post | undefined {
  return posts.find((p) => p.mine && !p.from_agent && !o.known.has(p.id) && p.reply_to === o.replyTo && p.body === o.body.trim()
    && (p.document?.title ?? null) === (o.doc?.title ?? null) && Date.parse(p.created_at) > o.at - 5 * 60_000);
}

export function useOutbox(ws: string, user: string, id: string) {
  const scope = `${user}:${ws}:${id}`;
  const list = useSyncExternalStore(subscribe, () => outbox.get(scope) ?? NONE);
  const qc = useQueryClient();
  const { send } = useChannelActions(ws);

  const go = async (o: Outgoing) => {
    const input: PostInput = {
      body: o.body.trim(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...(o.replyTo ? { reply_to: o.replyTo } : {}), ...(o.doc ? { document_id: o.doc.id } : {}), ...(o.approver ? { approver_id: o.approver.id } : {}),
    };
    // The answer can take a minute: meanwhile the posts are fetched again, so "looking into it" shows.
    const tick = mayAskAgent(input.body ?? '') ? window.setInterval(() => void qc.invalidateQueries({ queryKey: agentKeys.posts(ws, id).slice(0, -1) }), 3_000) : 0;
    try {
      const { post, reply } = await send.mutateAsync({ id, ...input });
      const made = reply ? [post, reply] : [post];
      const add = (items: Post[], more: Post[]) => [...items, ...more.filter((m) => !items.some((p) => p.id === m.id))];
      const root = post.reply_to ?? post.id;
      // Put it where it is read before it leaves the outbox, so it never blinks out.
      qc.setQueryData<List>(agentKeys.posts(ws, id, root), (d) => (d ? { ...d, items: add(d.items, made) } : post.reply_to ? d : { items: made, more: false }));
      if (!post.reply_to) qc.setQueryData<List>(agentKeys.posts(ws, id), (d) => d && { ...d, items: add(d.items, [post]) });
      set(scope, (l) => l.filter((x) => x.key !== o.key));
    } catch (error) {
      set(scope, (l) => l.map((x) => (x.key === o.key ? { ...x, error } : x)));
    } finally {
      window.clearInterval(tick);
    }
  };

  return {
    list,
    send(o: Pick<Outgoing, 'body' | 'replyTo' | 'doc' | 'approver' | 'known'>) {
      const out: Outgoing = { ...o, key: crypto.randomUUID(), at: Date.now(), error: null };
      set(scope, (l) => [...l, out]);
      void go(out);
    },
    retry(o: Outgoing) {
      const again = { ...o, at: Date.now(), error: null };
      set(scope, (l) => l.map((x) => (x.key === o.key ? again : x)));
      void go(again);
    },
    discard(o: Outgoing) {
      set(scope, (l) => l.filter((x) => x.key !== o.key));
    },
  };
}
export type Outbox = ReturnType<typeof useOutbox>;
