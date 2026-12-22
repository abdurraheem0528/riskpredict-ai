// Memory: what the person asked the Agent to remember. One line each, removed at once with a
// few seconds to take it back; one switch for using any of it.
import { useEffect, useRef, useState } from 'react';
import { useSession } from '../../../app/Session';
import { useToast } from '../../../app/Toast';
import { errorText } from '../../../api/errors';
import { useMemory, useMemoryActions, type Note } from '../api';
import { Btn, FormError, IconBtn, Nothing, SkeletonRows, Switch, Trouble, useGrow } from './kit';
import { when } from './words';
import './memory.css';

const MOST = 400;
/** How long a removed note can be taken back. */
const UNDO_MS = 8000;
const IDEAS = ['Show spend in US dollars', 'Our financial year starts in April', 'Keep briefs to one page'];

export function MemoryView() {
  const { workspace } = useSession();
  const ws = workspace.id;
  const toast = useToast();
  const memory = useMemory(ws);
  const act = useMemoryActions(ws);
  const [text, setText] = useState('');
  const [gone, setGone] = useState<Note[]>([]);
  const field = useRef<HTMLTextAreaElement>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useGrow(field, text, 5);
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach((t) => clearTimeout(t));
  }, []);

  const drop = (id: string) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setGone((g) => g.filter((n) => n.id !== id));
  };
  const add = () => {
    const note = text.trim();
    if (!note || act.add.isPending) return;
    act.add.mutate(note, { onSuccess: () => { setText(''); field.current?.focus(); } });
  };
  const remove = (n: Note) => {
    setGone((g) => [...g, n]);
    timers.current.set(n.id, setTimeout(() => drop(n.id), UNDO_MS));
    act.remove.mutate(n.id, { onError: (e) => { drop(n.id); toast({ text: errorText(e) }); } });
  };
  const restore = (n: Note) => {
    drop(n.id);
    field.current?.focus();
    act.add.mutate(n.text, { onError: (e) => toast({ text: `It was not put back. ${errorText(e)}` }) });
  };

  const on = act.enable.isPending ? act.enable.variables : (memory.data?.enabled ?? true);
  // A removed note keeps its place until it can no longer be taken back.
  const rows = [...(memory.data?.items ?? []).filter((n) => !gone.some((g) => g.id === n.id)), ...gone].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const left = MOST - text.length;

  return (
    <div className="hxp agv split mem">
      <div className="ak-col">
        <header className="ak-head"><div><h1>Memory</h1><p>What you asked RiskPredict to remember</p></div></header>
        <div className="memadd">
          <div className="box">
            <textarea ref={field} rows={1} value={text} maxLength={MOST} aria-label="Something to remember" placeholder="Something to remember"
              onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }} />
            {left < 60 && <span className="left" role="status">{left} left</span>}
            <Btn pri={!!text.trim()} disabled={!text.trim()} busy={act.add.isPending} onClick={add}>Add</Btn>
          </div>
          {act.add.isError && !act.add.isPending && <FormError error={act.add.error} />}
        </div>
        {memory.isPending && <SkeletonRows rows={4} />}
        {memory.isError && !memory.data && <Trouble error={memory.error} retry={() => void memory.refetch()} title="Your notes did not load" />}
        {memory.isSuccess && !rows.length && (
          <Nothing icon="memory" title="Nothing remembered yet" text="Add what you do not want to repeat, or say “remember that” in a chat.">
            <div className="ak-acts">{IDEAS.map((t) => <button key={t} type="button" className="idea" onClick={() => { setText(t); field.current?.focus(); }}>{t}</button>)}</div>
          </Nothing>
        )}
        {!!rows.length && (
          <ul className={on ? 'grp list notes' : 'grp list notes off'} aria-label="Notes">
            {rows.map((n) => <li key={n.id}>{gone.some((g) => g.id === n.id) ? <Removed onUndo={() => restore(n)} /> : (
              <div className="row static">
                <span className="rt"><span className="say">{n.text}</span><small>{when(n.created_at)}</small></span>
                <IconBtn name="trash" size={17} label={`Remove: ${n.text}`} title="Remove" onClick={() => remove(n)} />
              </div>
            )}</li>)}
          </ul>
        )}
      </div>
      <aside className="ak-side" aria-label="About memory">
        <div className="grp memuse">
          <div className="memsw"><b>Use memory</b>
            <Switch label="Use memory" on={on} disabled={!memory.data} onChange={(v) => act.enable.mutate(v, { onError: (e) => toast({ text: errorText(e) }) })} />
          </div>
          <p>{on ? 'RiskPredict reads these notes before it answers you in a chat. Only you can see them, and they are never used in a channel.'
            : 'Memory is off. Your notes are kept here, and RiskPredict does not read them. Only you can see them.'}</p>
        </div>
      </aside>
    </div>
  );
}

function Removed({ onUndo }: { onUndo: () => void }) {
  const undo = useRef<HTMLButtonElement>(null);
  // The button that was pressed is gone, so the focus stays in its place.
  useEffect(() => undo.current?.focus({ preventScroll: true }), []);
  return <div className="row static gone" role="status"><span className="rt"><small>Removed</small></span><button ref={undo} type="button" className="btn ak-btn" onClick={onUndo}>Undo</button></div>;
}
