import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { errorText } from '../../api/errors';
import type { Message } from '../../assistant/api';
import { previewJSON, previewRequest } from './previewApi';

const root = '/v1/agent';
const saved = root + '/sessions';
const memory = root + '/memory';
type Category = 'preference' | 'responsibility' | 'report_format' | 'decision';
const categories: Record<Category,string> = { preference: 'Preference', responsibility: 'Responsibility', report_format: 'Report format', decision: 'Decision' };
type Turn = { role: 'user' | 'assistant'; text: string };
type Saved = { id: string; title: string; folder: string; pinned: boolean; turn_count: number; messages?: Turn[] };
type Note = { id: string; category: Category; text: string; source_label: string; confirmed_at: string };
type Mode = 'saved' | 'memory';
type Settings = { recall_enabled: boolean };

function ConsentBox({ children }: { children: string }) {
  return <label><span><input name="consent" type="checkbox" required /> {children}</span></label>;
}

export function PrivatePanel({ ws, user, mode, readOnly, messages }: { ws: string; user: string; mode: Mode; readOnly: boolean; messages: Message[] }) {
  const qc = useQueryClient();
  const key = ['agent-private', ws, user];
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [selection, setSelection] = useState<string[]>([]);
  const [editing, setEditing] = useState<Note | null>(null);
  const [confirmDelete, setConfirmDelete] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const lastRequest = useRef<{ key: string; id: string } | null>(null);
  const list = useQuery({ queryKey: [...key, 'saved', query], enabled: mode === 'saved', retry: false,
    queryFn: ({ signal }) => previewJSON<{ items: Saved[] }>(ws, saved + '?query=' + encodeURIComponent(query), 'GET', undefined, signal) });
  const detail = useQuery({ queryKey: [...key, 'session', selected], enabled: !!selected && mode === 'saved', retry: false,
    queryFn: ({ signal }) => previewJSON<Saved>(ws, saved + '/' + selected, 'GET', undefined, signal) });
  const notes = useQuery({ queryKey: [...key, 'memory'], enabled: mode === 'memory', retry: false,
    queryFn: ({ signal }) => previewJSON<{ items: Note[] }>(ws, memory, 'GET', undefined, signal) });
  const prefs = useQuery({ queryKey: [...key, 'settings'], enabled: mode === 'memory', retry: false,
    queryFn: ({ signal }) => previewJSON<Settings>(ws, memory + '/settings', 'GET', undefined, signal) });
  const recalled = useQuery({ queryKey: [...key, 'recall'], enabled: mode === 'memory' && !!prefs.data?.recall_enabled, retry: false,
    queryFn: ({ signal }) => previewJSON<{ items: Note[] }>(ws, memory + '/recall', 'GET', undefined, signal) });

  const selectedTurns = messages.filter(msg => selection.includes(msg.id)).map(({ role, text }) => ({ role, text }));
  const size = selectedTurns.reduce((n, item) => n + new TextEncoder().encode(item.text).length, 0);
  const validSelection = selectedTurns.length > 0 && selectedTurns.length <= 200 && size <= 100000;

  function consentPost(path: string, body: Record<string, unknown>) {
    const k = JSON.stringify([path, body]);
    if (lastRequest.current?.key !== k) lastRequest.current = { key:k, id: crypto.randomUUID() };
    return previewJSON<Saved>(ws, path, 'POST', { ...body, consent: true, request_id: lastRequest.current.id });
  }

  async function act(fn: () => Promise<unknown>, success: string, consent = false, refresh = true) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await fn();
      if (consent) lastRequest.current = null;
      if (refresh) await qc.invalidateQueries({ queryKey: key });
      setNotice(success);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function setRecall(enabled: boolean) {
    if (!enabled) await qc.cancelQueries({ queryKey: [...key, 'recall'], exact: true });
    const result = await previewJSON<Settings>(ws, memory + '/settings', 'PUT', { recall_enabled: enabled });
    qc.setQueryData([...key, 'settings'], result);
    if (!result.recall_enabled) qc.removeQueries({ queryKey: [...key, 'recall'], exact: true });
  }

  async function download(id: string) {
    const response = await previewRequest(ws, saved + '/' + id + '/export');
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = 'riskpredict-session-' + id + '.json';
    document.body.append(anchor);
    anchor.click(); anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section className="ag-feature" aria-label={mode === 'saved' ? 'Private saved sessions' : 'Personal memory'}>
    {mode === 'saved' ? <>
      <h3>Private saved sessions</h3>
      <p>Only you can see your saved copies in this workspace. Chats are not saved here automatically.</p>
      {!readOnly && !!messages.length && <details><summary>Save selected chat messages</summary>
        <form onSubmit={e => {
          e.preventDefault(); const form = e.currentTarget; const data = new FormData(form);
          if (!data.has('consent') || !validSelection) return;
          void act(async () => {
            const created = await consentPost(saved, { title: data.get('title'), folder: data.get('folder'), messages: selectedTurns });
            setSelected(created.id); setSelection([]); form.reset();
          }, 'Private copy saved.', true);
        }}>
          <label>Snapshot title <input name="title" maxLength={120} required /></label>
          <label>Folder (optional) <input name="folder" maxLength={80} /></label>
          <fieldset><legend>Choose exactly which message text to save</legend>
            {messages.map(m => <label key={m.id}>
              <span><input type="checkbox" checked={selection.includes(m.id)} disabled={busy || m.text.length > 4000}
                onChange={e => setSelection(list => e.target.checked ? [...list, m.id] : list.filter(id => id !== m.id))} /> <strong>{m.role === 'user' ? 'You' : 'RiskPredict'}</strong></span>
              <span>{m.text.length > 4000 ? 'Too long to include in a saved copy.' : m.text}</span>
            </label>)}
          </fieldset>
          {!validSelection && selection.length > 0 && <p role="alert">Select up to 200 messages and 100 KB of text.</p>}
          <ConsentBox>Save only the selected text. Do not copy attachments or evidence cards.</ConsentBox>
          <button disabled={busy || !validSelection}>Save private copy</button>
        </form>
      </details>}
      <form onSubmit={e => { e.preventDefault(); setQuery(search.trim()); }}>
        <label>Search saved copies <input type="search" value={search} maxLength={120} onChange={e => setSearch(e.target.value)} /></label>
        <button>Search saved sessions</button>
      </form>
      {list.isPending && <p role="status">Loading saved sessions…</p>}
      {list.isError && <p role="alert">{errorText(list.error)} <button onClick={() => void list.refetch()}>Retry saved sessions</button></p>}
      {list.data?.items.length === 0 && <p>No matching saved copies.</p>}
      <ul>{list.data?.items.map(s => <li key={s.id}><button aria-pressed={s.id === selected} onClick={() => {
        setSelected(s.id); setConfirmDelete(''); setNotice(''); setError('');
      }}>{s.title}</button> · {s.turn_count} messages{s.folder ? ' · ' + s.folder : ''}{s.pinned ? ' · Pinned' : ''}</li>)}</ul>
      {detail.isError && <p role="alert">{errorText(detail.error)} <button onClick={() => void detail.refetch()}>Retry opening saved copy</button></p>}
      {detail.data && <section key={detail.data.id} aria-label="Selected saved copy">
        <h4>{detail.data.title}</h4>
        <ol>{detail.data.messages?.map((turn, i) => <li key={i}><strong>{turn.role === 'user' ? 'You' : 'RiskPredict'}</strong><p>{turn.text}</p></li>)}</ol>
        {!readOnly && <>
          <details><summary>Organize saved copy</summary><form onSubmit={e => {
            e.preventDefault(); const f = new FormData(e.currentTarget);
            void act(() => previewJSON(ws, saved + '/' + selected, 'PATCH', {
              title: f.get('title'), folder: f.get('folder'), pinned: f.has('pinned'),
            }), 'Saved copy updated.');
          }}>
            <label>Title <input name="title" defaultValue={detail.data.title} maxLength={120} required /></label>
            <label>Folder <input name="folder" defaultValue={detail.data.folder} maxLength={80} /></label>
            <label><span><input name="pinned" type="checkbox" defaultChecked={detail.data.pinned} /> Pin saved copy</span></label>
            <button disabled={busy}>Save organization</button>
          </form></details>
          {!!detail.data.turn_count && <details><summary>Branch saved copy</summary><form onSubmit={e => {
            e.preventDefault(); const form = e.currentTarget; const f = new FormData(form);
            if (!f.has('consent')) return;
            void act(async () => {
              const copy = await consentPost(saved + '/' + selected + '/branch', { title:f.get('title'), through_index:Number(f.get('through')) });
              setSelected(copy.id); form.reset();
            }, 'Private branch saved.', true);
          }}>
            <label>Branch name <input name="title" required maxLength={120} /></label>
            <label>Copy through message <select name="through">
              {detail.data.messages?.map((m,i) => <option key={i} value={i}>{i + 1}. {m.text.slice(0,80)}</option>)}
            </select></label>
            <ConsentBox>Save a separate private copy through the selected message.</ConsentBox>
            <button disabled={busy}>Save branch</button>
          </form></details>}
        </>}
        <div className="ag-feature-actions">
          <button disabled={busy} onClick={() => void act(() => download(selected), 'Download started.')}>Download JSON</button>
          <button disabled={busy} onClick={() => setConfirmDelete(selected)}>Delete saved copy</button>
          {confirmDelete === selected && <>
            <button disabled={busy} onClick={() => void act(async () => {
              await previewRequest(ws, saved + '/' + selected, { method:'DELETE' });
              qc.removeQueries({ queryKey:[...key, 'session', selected], exact:true });
              setSelected(''); setConfirmDelete('');
            }, 'Saved copy deleted. Original chat unchanged.')}>Confirm delete saved copy</button>
            <button onClick={() => setConfirmDelete('')}>Keep saved copy</button>
          </>}
        </div>
      </section>}
    </> : <>
      <h3>Personal memory</h3>
      <p>Only notes you enter here are saved. Nothing is learned from chats, and notes are not sent to an AI model.</p>
      {prefs.isError && <p role="alert">{errorText(prefs.error)} <button onClick={() => void prefs.refetch()}>Retry recall status</button></p>}
      {prefs.data && <>
        <p>Recall is {prefs.data.recall_enabled ? 'on' : 'off'}.</p>
        {prefs.data.recall_enabled && <button disabled={busy} onClick={() => void act(() =>
          setRecall(false), 'Recall turned off. Your notes are still editable.', false, false)}>Turn off recall</button>}
        {!prefs.data.recall_enabled && !readOnly && <form onSubmit={e => {
          e.preventDefault(); const f = e.currentTarget;
          if (!new FormData(f).has('consent')) return;
          void act(async () => {
            await setRecall(true); f.reset();
          }, 'Recall enabled for this account and workspace.', false, false);
        }}>
          <ConsentBox>Let RiskPredict show recent personal notes here.</ConsentBox>
          <button disabled={busy}>Turn on recall</button>
        </form>}
        {prefs.data.recall_enabled && <details><summary>Recently recalled notes</summary>
          {recalled.isError && <p role="alert">{errorText(recalled.error)}</p>}
          {recalled.data?.items.length === 0 && <p>No notes yet.</p>}
          <ul>{recalled.data?.items.map(n => <li key={n.id}>{n.text}</li>)}</ul>
        </details>}
      </>}
      {notes.isPending && <p role="status">Loading notes…</p>}
      {notes.isError && <p role="alert">{errorText(notes.error)} <button onClick={() => void notes.refetch()}>Retry personal notes</button></p>}
      {notes.data?.items.length === 0 && <p>No personal notes saved.</p>}
      <ul>{notes.data?.items.map(n => <li key={n.id}>
        <strong>{categories[n.category]}</strong><p>{n.text}</p><p>{n.source_label} · {new Date(n.confirmed_at).toLocaleDateString()}</p>
        <div className="ag-feature-actions">
          {!readOnly && <button onClick={() => setEditing(n)}>Edit note</button>}
          <button disabled={busy} onClick={() => setConfirmDelete(n.id)}>Delete note</button>
          {confirmDelete === n.id && <>
            <button disabled={busy} onClick={() => void act(async () => {
              await previewRequest(ws, memory + '/' + n.id, { method:'DELETE' });
              if (editing?.id === n.id) setEditing(null);
              setConfirmDelete('');
            }, 'Note deleted.')}>Confirm delete note</button>
            <button onClick={() => setConfirmDelete('')}>Keep note</button>
          </>}
        </div>
      </li>)}</ul>
      {!readOnly && <form key={editing?.id || 'new'} aria-label={editing ? 'Edit personal note' : 'Add personal note'} onSubmit={e => {
        e.preventDefault(); const form = e.currentTarget; const f = new FormData(form);
        const body = { category: f.get('category'), text: f.get('text'), source_label: f.get('label') };
        if (!f.has('consent')) return;
        void act(async () => {
          if (editing) await previewJSON(ws, memory + '/' + editing.id, 'PUT', body);
          else await consentPost(memory, body);
          form.reset(); setEditing(null);
        }, editing ? 'Note updated.' : 'Private note saved.', !editing);
      }}>
        <label>Note category <select name="category" defaultValue={editing?.category || 'preference'}>
          {Object.entries(categories).map(([v,label]) => <option key={v} value={v}>{label}</option>)}
        </select></label>
        <label>Personal note <textarea name="text" required maxLength={600} rows={3} defaultValue={editing?.text || ''} /></label>
        <label>Source label <input name="label" required maxLength={80} defaultValue={editing?.source_label || 'Added by you'} /></label>
        <ConsentBox>Save this note privately in this workspace.</ConsentBox>
        <button disabled={busy}>{editing ? 'Save note changes' : 'Save personal note'}</button>
        {editing && <button type="button" onClick={() => setEditing(null)}>Cancel editing</button>}
      </form>}
    </>}
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
  </section>;
}
