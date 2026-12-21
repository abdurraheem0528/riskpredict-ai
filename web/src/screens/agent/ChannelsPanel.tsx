import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, unwrap } from '../../api/client';
import { errorText } from '../../api/errors';
import { previewJSON, previewRequest } from './previewApi';

const channels = '/v1/agent/channels';
const reviewsPath = '/v1/agent/reviews';
type Channel = { id: string; name: string; created_by: string; visibility: 'workspace' | 'restricted'; unread?: number };
type Post = { id: string; body: string; author_id: string; parent_id: string | null; mentions: string[]; pinned: boolean; created_at: string };
type Review = { id: string; channel_id: string; reviewer_id: string; title: string; draft_text: string; status: string; reason: string | null; executes_action: false };
type Member = { user_id: string; channel_role: 'read' | 'post' };
const kinds = { report_draft: 'Report draft', mitigation_note: 'Mitigation note', scenario_note: 'Scenario note', supplier_message_draft: 'Supplier message draft' };
const itemList = <T,>(ws: string, path: string, signal: AbortSignal) => previewJSON<{ items: T[] }>(ws, path, 'GET', undefined, signal);

export function ChannelsPanel({ ws, user, readOnly }: { ws: string; user: string; readOnly: boolean }) {
  const qc = useQueryClient();
  const key = ['agent-channels', ws, user];
  const [selected, setSelected] = useState('');
  const [editingName, setEditingName] = useState('');
  const [visibility, setVisibility] = useState<'restricted' | 'workspace'>('restricted');
  const [draft, setDraft] = useState('');
  const [mention, setMention] = useState('');
  const [thread, setThread] = useState('');
  const [showSummary, setShowSummary] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const list = useQuery({ queryKey: [...key, 'list'], queryFn: ({ signal }) => itemList<Channel>(ws, channels, signal), retry: false });
  const active = list.data?.items.find(ch => ch.id === selected) ?? list.data?.items[0];
  const activeId = active?.id ?? '';
  const path = channels + '/' + activeId;
  const owner = !readOnly && active?.created_by === user;
  const roster = useQuery({
    queryKey: [...key, 'workspace-members'], enabled: !!activeId, retry: false,
    queryFn: ({ signal }) => unwrap(api.GET('/v1/workspaces/{workspace_id}/members', { params: { path: { workspace_id: ws } }, signal })),
  });
  const display = (id: string) => {
    const person = roster.data?.items.find(m => m.user.id === id)?.user;
    return id === user ? 'You' : person?.display_name || person?.email || 'Workspace member';
  };
  const posts = useQuery({
    queryKey: [...key, 'posts', activeId, thread], enabled: !!activeId, retry: false,
    queryFn: ({ signal }) => itemList<Post>(ws, path + '/posts' + (thread ? '?thread=' + encodeURIComponent(thread) : ''), signal),
  });
  const grants = useQuery({
    queryKey: [...key, 'grants', activeId], enabled: !!owner && active?.visibility === 'restricted', retry: false,
    queryFn: ({ signal }) => itemList<Member>(ws, path + '/members', signal),
  });
  const summary = useQuery({
    queryKey: [...key, 'unread', activeId], enabled: !!activeId && showSummary, retry: false,
    queryFn: ({ signal }) => itemList<{ id: string; excerpt: string; author_id: string }>(ws, path + '/summary', signal),
  });
  const reviews = useQuery({
    queryKey: [...key, 'reviews'], enabled: !!activeId, retry: false,
    queryFn: ({ signal }) => itemList<Review>(ws, reviewsPath, signal),
  });
  const people = roster.data?.items.filter(m => m.user.id !== user) ?? [];
  const addressed = people.filter(m => active?.visibility === 'workspace' || m.user.id === active?.created_by ||
    grants.data?.items.some(g => g.user_id === m.user.id));
  const eligible = addressed.filter(m => m.role !== 'viewer' && (active?.visibility === 'workspace' ||
    m.user.id === active?.created_by || grants.data?.items.some(g => g.user_id === m.user.id && g.channel_role === 'post')));

  function select(id: string) {
    setSelected(id); setThread(''); setShowSummary(false); setDraft(''); setMention(''); setError(''); setNotice('');
  }

  async function act(fn: () => Promise<unknown>, success: string) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: key });
      setNotice(success);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return <section className="ag-feature" aria-label="Workspace channels">
    <h3>Workspace channels</h3>
    <p>Posts stay in this workspace channel. They are separate from your private chats.</p>
    {list.isPending && <p role="status">Loading channels…</p>}
    {list.isError && <p role="alert">{errorText(list.error)} <button onClick={() => void list.refetch()}>Retry channels</button></p>}
    {list.data?.items.length === 0 && <p>No channels are available yet.</p>}
    {!!list.data?.items.length && <label>Channel <select value={activeId} onChange={e => select(e.currentTarget.value)}>
      {list.data.items.map(ch => <option key={ch.id} value={ch.id}>{ch.name} · {ch.visibility}{ch.unread ? ' · ' + ch.unread + ' unread' : ''}</option>)}
    </select></label>}
    {!readOnly && <details><summary>Create a channel</summary><form onSubmit={e => {
      e.preventDefault();
      void act(async () => {
        const newChannel = await previewJSON<Channel>(ws, channels, 'POST', { name: editingName.trim(), visibility });
        select(newChannel.id); setEditingName('');
      }, 'Channel created.');
    }}>
      <label>Channel name <input required value={editingName} onChange={e => setEditingName(e.target.value)} minLength={3} maxLength={60} pattern="[a-z0-9][a-z0-9\-]{1,58}[a-z0-9]" /></label>
      <label>Visibility <select value={visibility} onChange={e => setVisibility(e.target.value === 'workspace' ? 'workspace' : 'restricted')}>
        <option value="restricted">Restricted to selected members</option><option value="workspace">All workspace members</option>
      </select></label>
      <button disabled={busy}>Create channel</button>
    </form></details>}
    {active && <>
      <div className="ag-feature-actions">
        <button onClick={() => setShowSummary(v => !v)}>{showSummary ? 'Hide unread excerpts' : 'Show unread excerpts'}</button>
        <button disabled={busy} onClick={() => void act(() => previewRequest(ws, path + '/read', { method: 'POST' }), 'Channel marked read.')}>Mark channel read</button>
        {thread && <button onClick={() => setThread('')}>Back to channel posts</button>}
      </div>
      {showSummary && <section aria-label="Unread excerpts">
        {summary.isError && <p role="alert">{errorText(summary.error)} <button onClick={() => void summary.refetch()}>Retry excerpts</button></p>}
        {summary.isPending && <p role="status">Loading unread excerpts…</p>}
        {summary.data?.items.length === 0 && <p>No unread excerpts.</p>}
        <ul>{summary.data?.items.map(post => <li key={post.id}>{display(post.author_id)}: {post.excerpt}</li>)}</ul>
      </section>}
      {posts.isError && <p role="alert">{errorText(posts.error)} <button onClick={() => void posts.refetch()}>Retry posts</button></p>}
      {posts.isPending && <p role="status">Loading posts…</p>}
      {posts.data?.items.length === 0 && <p>No posts yet.</p>}
      <ul>{posts.data?.items.map(post => <li key={post.id}>
        <strong>{display(post.author_id)}</strong> · <time dateTime={post.created_at}>{new Date(post.created_at).toLocaleString()}</time>
        {post.pinned && ' · Pinned'}{post.parent_id && ' · Reply'}
        <p>{post.body}</p>{!!post.mentions.length && <p>Mentioned: {post.mentions.map(display).join(', ')}</p>}
        <div className="ag-feature-actions">
          {!post.parent_id && !thread && <button onClick={() => setThread(post.id)}>Open thread</button>}
          {owner && <button disabled={busy} onClick={() => void act(() => previewJSON(ws, path + '/posts/' + post.id + '/pin', 'PUT', { pinned: !post.pinned }), post.pinned ? 'Post unpinned.' : 'Post pinned.')}>{post.pinned ? 'Unpin post' : 'Pin post'}</button>}
        </div>
      </li>)}</ul>
      {!readOnly && <form onSubmit={e => {
        e.preventDefault();
        if (!draft.trim()) return;
        void act(async () => {
          await previewJSON(ws, path + '/posts', 'POST', { body: draft.trim(), parent_id: thread || null, mentions: mention ? [mention] : [] });
          setDraft(''); setMention('');
        }, 'Post added to this channel.');
      }}>
        <label>{thread ? 'Thread reply' : 'Channel message'} <textarea required rows={3} maxLength={2000} value={draft} onChange={e => setDraft(e.target.value)} /></label>
        {!!addressed.length && <label>Mention (optional) <select value={mention} onChange={e => setMention(e.target.value)}>
          <option value="">No mention</option>{addressed.map(m => <option key={m.user.id} value={m.user.id}>{display(m.user.id)}</option>)}
        </select></label>}
        <button disabled={busy || !draft.trim()}>{thread ? 'Post reply' : 'Post to channel'}</button>
      </form>}
      {owner && active.visibility === 'restricted' && <details><summary>Manage restricted access</summary>
        {grants.isError && <p role="alert">{errorText(grants.error)}</p>}
        {roster.isError && <p role="alert">{errorText(roster.error)}</p>}
        <ul>{grants.data?.items.map(m => <li key={m.user_id}>{display(m.user_id)} · {m.channel_role}
          {' '}<button disabled={busy} onClick={() => void act(() => previewRequest(ws, path + '/members/' + m.user_id, { method: 'DELETE' }), 'Channel access removed.')}>Revoke access</button>
        </li>)}</ul>
        <form onSubmit={e => {
          e.preventDefault(); const form = new FormData(e.currentTarget);
          void act(() => previewJSON(ws, path + '/members', 'PUT', { user_id: form.get('member'), channel_role: form.get('access') }), 'Channel access saved.');
        }}>
          <label>Member <select name="member" required><option value="">Choose a member</option>{people.map(m => <option key={m.user.id} value={m.user.id}>{display(m.user.id)}</option>)}</select></label>
          <label>Access <select name="access"><option value="read">Read</option><option value="post">Read and post</option></select></label>
          <button disabled={busy || !people.length}>Save channel access</button>
        </form>
      </details>}
      <section aria-label="Internal draft reviews">
        <h4>Internal draft reviews</h4>
        <p>Approval is for the draft text only. No message is sent and no action runs.</p>
        {reviews.isError && <p role="alert">{errorText(reviews.error)} <button onClick={() => void reviews.refetch()}>Retry reviews</button></p>}
        {reviews.data?.items.filter(r => r.channel_id === activeId).length === 0 && <p>No reviews for you in this channel.</p>}
        <ul>{reviews.data?.items.filter(r => r.channel_id === activeId).map(r => <li key={r.id}>
          <details><summary>{r.title} · {r.status}</summary><p>{r.draft_text}</p>{r.reason && <p>{r.reason}</p>}
            {r.status === 'pending' && r.reviewer_id === user && !readOnly && <form onSubmit={e => {
              e.preventDefault();
              const form = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
              const decision = form.get('decision');
              if (decision !== 'approved' && decision !== 'rejected') return;
              void act(() => previewJSON(ws, reviewsPath + '/' + r.id + '/decision', 'POST', { decision, reason: form.get('reason') }), 'Draft decision saved. Nothing was executed.');
            }}>
              <label>Decision note (optional) <input name="reason" maxLength={400} /></label>
              <div className="ag-feature-actions">
                <button name="decision" value="approved" disabled={busy}>Approve draft text</button>
                <button name="decision" value="rejected" disabled={busy}>Reject draft text</button>
              </div>
            </form>}
          </details>
        </li>)}</ul>
        {!readOnly && <details><summary>Request a draft review</summary>
          {!eligible.length && <p>No eligible reviewers are listed. Restricted reviewers need channel posting access.</p>}
          <form key={activeId} onSubmit={e => {
            e.preventDefault(); const f = e.currentTarget; const v = new FormData(f);
            void act(async () => {
              await previewJSON(ws, path + '/reviews', 'POST', {
                kind: v.get('kind'), reviewer_id: v.get('reviewer'), title: v.get('title'), draft_text: v.get('text'),
              }); f.reset();
            }, 'Draft submitted for internal review.');
          }}>
            <label>Reviewer <select name="reviewer" required><option value="">Choose a reviewer</option>{eligible.map(m => <option key={m.user.id} value={m.user.id}>{display(m.user.id)}</option>)}</select></label>
            <label>Draft type <select name="kind">{Object.entries(kinds).map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></label>
            <label>Draft title <input name="title" required maxLength={160} /></label>
            <label>Draft text <textarea name="text" required maxLength={4000} rows={4} /></label>
            <button disabled={busy || !eligible.length}>Request review</button>
          </form>
        </details>}
      </section>
    </>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
  </section>;
}
