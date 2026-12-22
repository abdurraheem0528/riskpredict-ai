// One message in the conversation. The person's is a bubble on the right with what they attached; the answer is one to
// three short bubbles on the left, its cards below them, and Copy and Read aloud when it is pointed at.
import { memo, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useToast } from '../../app/Toast';
import { errorText } from '../../api/errors';
import { navigate } from '../../lib/router';
import { CardView } from '../../assistant/cards';
import type { ChatDetail, Message as Msg } from '../../assistant/api';
import { Said, wordsOf } from '../../assistant/say';
import { threadKey, useChatActions } from './chats';
import { ShareChat } from './Organise';
import { chatTo } from './place';
import { AgentIcon } from './icons';
import { Popover } from './views/kit';
import { canSpeak, speak, stopSpeaking, useSpeaking } from './voice';

/** `asked` marks the question the page keeps in view while it is answered. */
export function Question({ ref, text, files, asked, id }: { ref?: Ref<HTMLDivElement>; text: string; files?: { id: string; name: string }[]; asked?: boolean; id?: string }) {
  return (
    <div className="ag-mine" data-asked={asked || undefined} data-m={id}>
      {files?.length ? <ul className="ag-given" aria-label="Attached">{files.map((f) => <li key={f.id}><AgentIcon name="file" size={15} /><span>{f.name}</span></li>)}</ul> : null}
      <div className="ag-bubble" ref={ref}><span className="vh">You: </span>{text}</div>
    </div>
  );
}

function ReadAloud({ m }: { m: Msg }) {
  const on = useSpeaking() === m.id;
  const label = on ? 'Stop reading' : 'Read aloud';
  return (
    <button type="button" className={`hib${on ? ' ag-on' : ''}`} aria-label={label} title={label} aria-pressed={on} onClick={() => (on ? stopSpeaking() : speak(m.id, m.text))}>
      {on ? <i className="ag-square" /> : <AgentIcon name="speaker" size={17} />}
    </button>
  );
}

/** What this answer was built from, in words: the records it read, the pages, the files. */
function LookedAt({ lines }: { lines: string[] }) {
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <>
      <button ref={button} type="button" className={`hib${open ? ' ag-on' : ''}`} aria-label="What I looked at" title="What I looked at" aria-haspopup="dialog" aria-expanded={open}
        onClick={() => setOpen(true)}><AgentIcon name="search" size={16} /></button>
      {open && (
        <Popover anchor={button.current} onClose={close} width={300} onPlaced={() => list.current?.focus({ preventScroll: true })}>
          <div ref={list} role="dialog" aria-label="What I looked at" className="ag-looked" tabIndex={-1} onKeyDown={(e) => { if (e.key === 'Tab') { e.preventDefault(); close(); } }}>
            <h3>What I looked at</h3>
            <ul>{lines.map((l) => <li key={l}>{l}</li>)}</ul>
          </div>
        </Popover>
      )}
    </>
  );
}

export const Answer = memo(function Answer({ m, ws, chat, arriving, onArrive }: {
  m: Msg; ws: string; chat: string;
  /** It has just come in: its parts rise into place. */
  arriving: boolean;
  onArrive: (parts: HTMLElement[]) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const box = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  useLayoutEffect(() => {
    if (!arriving || moved.current) return;
    moved.current = true;
    onArrive([...box.current!.children] as HTMLElement[]);
  }, [arriving, onArrive]);
  // A confirmed proposal comes back with the message as it is now; it stays that way in the thread.
  const keep = (next: Msg) => qc.setQueryData<ChatDetail>(threadKey(ws, chat), (d) => d && { ...d, messages: d.messages.map((x) => (x.id === next.id ? next : x)) });
  const actions = useChatActions(ws);
  const [branching, setBranching] = useState(false);
  const [sharing, setSharing] = useState(false);
  const branch = async () => {
    setBranching(true);
    try {
      navigate(chatTo((await actions.branch(chat, m.id)).id));
    } catch (e) {
      toast({ text: errorText(e) });
      setBranching(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(wordsOf(m.text));
      toast({ text: 'Copied' });
    } catch {
      toast({ text: 'Select the text to copy it' });
    }
  };
  return (
    <article className="ag-answer says" aria-label="RiskPredict" ref={box} data-m={m.id}
      onAnimationEnd={(e) => {
        if (e.animationName !== 'ag-rise' || !(e.target instanceof HTMLElement)) return;
        e.target.classList.remove('ag-enter');
        e.target.style.removeProperty('--ag-delay');
      }}>
      {m.text && <Said text={m.text} links={m.links} />}
      {(m.cards ?? []).map((c, i) => <CardView key={i} card={c} message={m.id} index={i} onMessage={keep} />)}
      {m.text && (
        <div className="ag-tools">
          <button type="button" className="hib" aria-label="Copy" title="Copy" onClick={() => void copy()}><AgentIcon name="copy" size={16} /></button>
          {canSpeak() && <ReadAloud m={m} />}
          {!!m.trace?.length && <LookedAt lines={m.trace} />}
          <button type="button" className="hib" aria-label="Branch from here" title="Branch from here" disabled={branching} onClick={() => void branch()}><AgentIcon name="branch" size={16} /></button>
          <button type="button" className="hib" aria-label="Share this answer" title="Share this answer" onClick={() => setSharing(true)}><AgentIcon name="share" size={16} /></button>
        </div>
      )}
      {sharing && <ShareChat chat={chat} message={m.id} onClose={() => setSharing(false)} />}
    </article>
  );
});
