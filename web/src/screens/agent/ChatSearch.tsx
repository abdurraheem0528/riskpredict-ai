// Search the chats (⌘K), in the same palette as the other views' search (app/JumpTo.tsx, RM-Jump).
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useSession } from '../../app/Session';
import { errorText } from '../../api/errors';
import { ago } from '../../lib/format';
import { navigate } from '../../lib/router';
import { useChatList } from './chats';
import { AgentIcon } from './icons';
import { chatTo } from './place';
import '../../app/rm-jump.css';

function Marked({ text, find }: { text: string; find: string }) {
  const at = find ? text.toLowerCase().indexOf(find.toLowerCase()) : -1;
  return at < 0 ? text : <>{text.slice(0, at)}<mark>{text.slice(at, at + find.length)}</mark>{text.slice(at + find.length)}</>;
}

export function ChatSearch({ onClose, onNewChat }: { onClose: () => void; onNewChat: () => void }) {
  const { workspace } = useSession();
  const [text, setText] = useState('');
  const [asked, setAsked] = useState('');
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const q = text.trim();
  useEffect(() => {
    const t = setTimeout(() => setAsked(q), 200);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    const before = document.activeElement;
    input.current?.focus();
    return () => { if (before instanceof HTMLElement && before.isConnected) before.focus(); };
  }, []);
  const found = useChatList(workspace.id, { q: asked });
  const chats = (found.data?.pages.flatMap((p) => p.items) ?? []).slice(0, 12);
  const rows = [...chats.map((c) => ({ key: c.id, label: c.title, said: c.match?.snippet, hint: ago(c.updated_at), icon: c.pinned ? ('pin' as const) : ('chats' as const),
    go: () => navigate(c.match ? `${chatTo(c.id)}&m=${encodeURIComponent(c.match.message_id)}` : chatTo(c.id)) })),
    ...(q ? [] : [{ key: 'new', label: 'New chat', said: undefined, hint: '', icon: 'compose' as const, go: onNewChat }])];
  const on = Math.min(at, Math.max(0, rows.length - 1));
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [on]);
  const busy = found.isPending || q !== asked || (found.isFetching && found.isPlaceholderData);

  const pick = (i: number) => {
    onClose();
    rows[i]?.go();
  };
  const onKey = (e: KeyboardEvent) => {
    const typing = e.target === input.current;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
    else if (e.key === 'Tab') { e.preventDefault(); (typing ? dismiss : input).current?.focus(); }
    else if (typing && e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(on + 1, rows.length - 1)); }
    else if (typing && e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(on - 1, 0)); }
    else if (typing && e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (rows[on] && !busy) pick(on); }
  };
  return (
    <>
      <div className="scrim" onClick={onClose} aria-hidden="true" />
      <div className="palette rm-jump" role="dialog" aria-modal="true" aria-label="Search chats" onKeyDown={onKey}>
        <div className="ph">
          <AgentIcon name="search" size={20} />
          <input ref={input} value={text} onChange={(e) => { setText(e.target.value); setAt(0); }} placeholder="Search your chats" aria-label="Search your chats" maxLength={100}
            role="combobox" aria-expanded="true" aria-controls="chat-found" aria-activedescendant={rows[on] ? `chat-found-${on}` : undefined} autoComplete="off" spellCheck={false} />
          <button ref={dismiss} type="button" className="jump-dismiss" aria-label="Close search" onClick={onClose}><span className="kbd" aria-hidden="true">esc</span><AgentIcon name="close" size={16} /></button>
        </div>
        <div ref={list} className="pl" id="chat-found" role="listbox" aria-label={q ? 'Chats found' : 'Recent chats'} aria-busy={busy}>
          {found.isError && !found.data ? <div className="t13 ag-said" role="alert">{errorText(found.error)}</div>
            : !chats.length && <div className="t13 ag-said" role="status">{busy ? 'Searching' : q ? `Nothing matches “${q}”.` : 'You have no chats yet.'}</div>}
          {rows.map((r, i) => (
            <button key={r.key} id={`chat-found-${i}`} type="button" role="option" aria-selected={i === on} tabIndex={-1} className="mi" onMouseMove={() => i !== on && setAt(i)} onClick={() => pick(i)}>
              <AgentIcon name={r.icon} />
              <span className="mt"><span><Marked text={r.label} find={q} /></span>{r.said && <small><Marked text={r.said} find={q} /></small>}</span>
              {r.hint && <small>{r.hint}</small>}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
