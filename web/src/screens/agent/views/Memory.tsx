// Memory: what RiskPredict was asked to remember, in three places kept apart: the person's own, the company's and
// each channel's. One line each, changed where it is, removed at once with a few seconds to take it back.
import { useEffect, useRef, useState } from 'react';
import { useSession } from '../../../app/Session';
import { useToast } from '../../../app/Toast';
import { errorText } from '../../../api/errors';
import type { S } from '../../../api/queries';
import { Link } from '../../../lib/router';
import { channelTo } from '../place';
import { useMemory, useMemoryActions, type Note } from '../api';
import { Btn, Choose, FormError, IconBtn, Nothing, Seg, SkeletonRows, Switch, Trouble, useGrow } from './kit';
import { when } from './words';
import './memory.css';

const MOST = 400;
/** How long a removed note can be taken back. */
const UNDO_MS = 8000;
const IDEAS = ['Show spend in US dollars', 'Our financial year starts in April', 'Keep briefs to one page'];

type Where = 'you' | 'company' | 'channel';
const PLACES = [{ value: 'you', label: 'You' }, { value: 'company', label: 'Company' }, { value: 'channel', label: 'Channels' }] as const;
const OWN = [['', 'No heading'], ['reports', 'How I like reports'], ['responsibilities', 'My responsibilities'], ['following', 'What I follow'], ['talking', 'How to talk to me'], ['decisions', 'Past decisions']] as const;
const COMPANY = [['', 'No heading'], ['objectives', 'Objectives'], ['suppliers', 'Important suppliers'], ['risk_tolerance', 'Risk tolerance'], ['policies', 'Policies'], ['mitigation', 'Preferred ways to mitigate'], ['reporting', 'Reporting']] as const;
type Any = Note & Partial<Pick<S['AgentSharedNote'], 'added_by' | 'from_channel'>>;

export function MemoryView() {
  const { workspace } = useSession();
  const ws = workspace.id;
  const toast = useToast();
  const memory = useMemory(ws);
  const act = useMemoryActions(ws);
  const [text, setText] = useState('');
  const [gone, setGone] = useState<Any[]>([]);
  const [where, setWhere] = useState<Where>('you');
  const [heading, setHeading] = useState('');
  const [room, setRoom] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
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
    act.add.mutate(input(note, heading), { onSuccess: () => { setText(''); field.current?.focus(); } });
  };
  const channels = memory.data?.channels ?? [];
  const channel = channels.find((c) => c.id === room) ?? channels[0];
  const may = where !== 'company' || !!memory.data?.can_change_company;
  const headings = where === 'company' ? COMPANY : where === 'you' ? OWN : null;
  const input = (note: string, under: string) => ({ text: note, where, heading: under, ...(where === 'channel' ? { channel_id: channel!.id } : {}) });
  const move = (n: Any, to: 'you' | 'company') => act.change.mutate({ id: n.id, where: to, heading: '' }, {
    onSuccess: () => toast({ text: to === 'company' ? 'Moved to Company' : 'Moved to You' }), onError: (e) => toast({ text: errorText(e) }),
  });
  const remove = (n: Any) => {
    setGone((g) => [...g, n]);
    timers.current.set(n.id, setTimeout(() => drop(n.id), UNDO_MS));
    act.remove.mutate(n.id, { onError: (e) => { drop(n.id); toast({ text: errorText(e) }); } });
  };
  const restore = (n: Any) => {
    drop(n.id);
    field.current?.focus();
    act.add.mutate(input(n.text, n.heading ?? ''), { onError: (e) => toast({ text: `It was not put back. ${errorText(e)}` }) });
  };

  const on = act.enable.isPending ? act.enable.variables : (memory.data?.enabled ?? true);
  // A removed note keeps its place until it can no longer be taken back.
  const kept: Any[] = (where === 'you' ? memory.data?.items : where === 'company' ? memory.data?.company : channel?.notes) ?? [];
  const rows = [...kept.filter((n) => !gone.some((g) => g.id === n.id)), ...gone].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const under = (n: Any) => (headings?.find(([v]) => v === n.heading && v !== '')?.[1]);
  const meta = (n: Any) => {
    const from = channels.find((c) => c.id === n.from_channel);
    return <>{under(n) ? `${under(n)} · ` : ''}{n.added_by ? `Added by ${n.added_by}, ` : ''}{when(n.created_at)}{from && <>, from <Link to={channelTo(from.id)}>#{from.name}</Link></>}</>;
  };
  const left = MOST - text.length;

  return (
    <div className="hxp agv split mem">
      <div className="ak-col">
        <header className="ak-head"><div><h1>Memory</h1><p>{where === 'you' ? 'What you asked RiskPredict to remember' : where === 'company' ? `What holds for all of ${workspace.name}` : 'What holds for one channel'}</p></div></header>
        <div className="memwhere">
          <Seg label="Whose memory" value={where} options={PLACES} onChange={(v) => { setWhere(v); setHeading(''); setEditing(null); setGone([]); act.add.reset(); }} />
          {where === 'channel' && channel && <Choose label="Channel" value={channel.id} onChange={(v) => { setRoom(v); setGone([]); }} options={channels.map((c) => ({ value: c.id, label: `#${c.name}` }))} />}
          {where === 'company' && may && <Choose label="Heading" value={heading} onChange={setHeading} options={COMPANY.map(([value, label]) => ({ value, label }))} />}
          {where === 'you' && <Choose label="Heading" value={heading} onChange={setHeading} options={OWN.map(([value, label]) => ({ value, label }))} />}
        </div>
        {!may && <p className="memview">View only. People who can make changes add the company’s notes.</p>}
        {may && <div className="memadd">
          <div className="box">
            <textarea ref={field} rows={1} value={text} maxLength={MOST} aria-label="Something to remember" placeholder="Something to remember"
              onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }} />
            {left < 60 && <span className="left" role="status">{left} left</span>}
            <Btn pri={!!text.trim()} disabled={!text.trim()} busy={act.add.isPending} onClick={add}>Add</Btn>
          </div>
          {act.add.isError && !act.add.isPending && <FormError error={act.add.error} />}
        </div>}
        {memory.isPending && <SkeletonRows rows={4} />}
        {memory.isError && !memory.data && <Trouble error={memory.error} retry={() => void memory.refetch()} title="Your notes did not load" />}
        {memory.isSuccess && !rows.length && (
          <Nothing icon="memory" title="Nothing remembered yet" text={where === 'you' ? 'Add what you do not want to repeat, or say “remember that” in a chat.'
            : where === 'company' ? 'Objectives, important suppliers, risk tolerance and policies go here. RiskPredict reads them for everyone.' : 'What RiskPredict should know when it answers in this channel.'}>
            {where === 'you' && <div className="ak-acts">{IDEAS.map((t) => <button key={t} type="button" className="idea" onClick={() => { setText(t); field.current?.focus(); }}>{t}</button>)}</div>}
          </Nothing>
        )}
        {!!rows.length && (
          <ul className={on || where !== 'you' ? 'grp list notes' : 'grp list notes off'} aria-label="Notes">
            {rows.map((n) => <li key={n.id}>{gone.some((g) => g.id === n.id) ? <Removed onUndo={() => restore(n)} /> : editing === n.id ? (
              <Edit note={n} busy={act.change.isPending} error={act.change.isError ? act.change.error : null} onClose={() => { setEditing(null); act.change.reset(); }}
                onSave={(t) => act.change.mutate({ id: n.id, text: t }, { onSuccess: () => setEditing(null) })} />
            ) : (
              <div className="row static">
                <span className="rt"><span className="memnote">{n.text}</span><small>{meta(n)}</small></span>
                {may && <>
                  {where === 'you' && memory.data?.can_change_company && <Btn onClick={() => move(n, 'company')}>To Company</Btn>}
                  {where === 'company' && <Btn onClick={() => move(n, 'you')}>To You</Btn>}
                  <IconBtn name="pencil" size={17} label={`Change: ${n.text}`} title="Change" onClick={() => { act.change.reset(); setEditing(n.id); }} />
                  <IconBtn name="trash" size={17} label={`Remove: ${n.text}`} title="Remove" onClick={() => remove(n)} />
                </>}
              </div>
            )}</li>)}
          </ul>
        )}
      </div>
      <aside className="ak-side" aria-label="About memory">
        <div className="grp memuse">
          <div className="memsw"><b>Use my memory</b>
            <Switch label="Use my memory" on={on} disabled={!memory.data} onChange={(v) => act.enable.mutate(v, { onError: (e) => toast({ text: errorText(e) }) })} />
          </div>
          <p>{on ? 'RiskPredict reads your notes before it answers you in a chat. Only you can see them, and they are never used in a channel.'
            : 'Your memory is off. Your notes are kept here, and RiskPredict does not read them. Only you can see them.'}</p>
          <p>Company notes are read for everyone, and a channel’s when RiskPredict answers there. They guide how it answers. They never change a risk or give permission.</p>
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

function Edit({ note, busy, error, onSave, onClose }: { note: Note; busy: boolean; error: unknown; onSave: (text: string) => void; onClose: () => void }) {
  const [text, setText] = useState(note.text);
  const area = useRef<HTMLTextAreaElement>(null);
  useGrow(area, text, 5);
  useEffect(() => area.current?.focus(), []);
  const save = () => { const t = text.trim(); if (t === note.text) onClose(); else if (t) onSave(t); };
  return (
    <div className="row static memedit">
      <textarea ref={area} rows={1} maxLength={MOST} value={text} aria-label="Change the note" className="ak-input" onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); save(); } }} />
      <Btn onClick={onClose} disabled={busy}>Cancel</Btn>
      <Btn pri busy={busy} disabled={!text.trim()} onClick={save}>Save</Btn>
      {error ? <FormError error={error} /> : null}
    </div>
  );
}
