// Where the person writes (docs/agent.md: the chat does the work). Enter sends, Shift+Enter breaks the line. The plus
// attaches files, turns on web research, and starts a document or a schedule; the microphone writes what is said.
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from 'react';
import { useSession } from '../../app/Session';
import { useToast } from '../../app/Toast';
import { MAX_TEXT } from '../../assistant/api';
import { KIND_NAME } from '../../assistant/agent-cards';
import { FILE_TYPES, useAgentHome, useSetMode, type Mode } from './api';
import { filled, MAX_FILES, useComposer, useRun, type Attachment, type Conversations } from './conversations';
import { AgentIcon } from './icons';
import { MenuButton, Popover, useGrow } from './views/kit';
import { ABOUT, aKind, KINDS } from './views/words';
import { canDictate, canSpeak, stopSpeaking, useDictation, useSpokenChat } from './voice';

const SCHEDULE = ['Every ', 'Monday at 9:00 am', ', make me an executive brief'] as const;
const FILE_KIND = { pdf: 'PDF', docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint', csv: 'CSV', txt: 'Text', image: 'Picture' } as const;
const touch = () => !!window.matchMedia?.('(pointer:coarse)').matches;

const MODES: { value: Mode; label: string; about: string }[] = [
  { value: 'ask', label: 'Ask', about: 'I look things up and advise. I make and change nothing.' },
  { value: 'assist', label: 'Assist', about: 'I make your own things at once, and ask before others see a change.' },
  { value: 'auto', label: 'Auto', about: 'As Assist, and your tasks may also do what you allowed on each one.' },
];

function FileChip({ f, onRemove }: { f: Attachment; onRemove: () => void }) {
  const line = f.state === 'reading' ? 'Reading' : f.say ?? (f.file ? FILE_KIND[f.file.kind] : '');
  return (
    <li className={`ag-file ag-${f.state}`}>
      <span className="ag-file-i">{f.state === 'reading' ? <span className="gc-spin" /> : <AgentIcon name="file" size={18} />}</span>
      <span className="ag-file-t"><b>{f.name}</b><small role={f.state === 'failed' ? 'alert' : 'status'}>{line}</small></span>
      <button type="button" className="hib" aria-label={`Remove ${f.name}`} title="Remove" onClick={onRemove}><AgentIcon name="close" size={15} /></button>
    </li>
  );
}

export type ComposerHandle = { focus: () => void; write: (before: string, chosen?: string, after?: string) => void; attach: (files: File[]) => void };

export function Composer({ ref, talk, chat, blocked, prepare, answer }: {
  ref: Ref<ComposerHandle>;
  talk: Conversations;
  /** The conversation this belongs to (a chat's id, or a new one's key). */
  chat: string;
  blocked: boolean;
  /** Sends the question flying; resolves when it has landed. */
  prepare: (from: HTMLElement) => Promise<void> | undefined;
  /** The last thing the Agent said: a spoken conversation reads it aloud. */
  answer: { id: string; text: string } | null;
}) {
  const c = useComposer(talk, chat);
  const run = useRun(talk, chat);
  const busy = run?.state === 'working' || run?.state === 'looking';
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const plus = useRef<HTMLDivElement>(null);
  const [kinds, setKinds] = useState(false);
  const [modes, setModes] = useState(false);
  const { workspace } = useSession();
  const toast = useToast();
  const mode = useAgentHome(workspace.id).data?.mode ?? 'assist';
  const setMode = useSetMode(workspace.id);
  useGrow(input, c.text, 8);

  const write = useCallback((before: string, chosen = '', after = '') => {
    const now = talk.composer(chat).text.trimEnd();
    const start = now ? `${now}\n` : '';
    talk.edit(chat, { text: start + before + chosen + after });
    requestAnimationFrame(() => {
      const from = start.length + before.length;
      input.current?.focus();
      input.current?.setSelectionRange(from, from + chosen.length);
    });
  }, [talk, chat]);
  const attach = useCallback((files: File[]) => { if (files.length) talk.attach(chat, files); }, [talk, chat]);
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus(), write, attach }), [write, attach]);
  // Ready to type, except on a touch screen, where that would open the keyboard over the page.
  useEffect(() => { if (!touch()) input.current?.focus({ preventScroll: true }); }, []);

  // Dictation goes after what was already there.
  const base = useRef('');
  const heard = useCallback((words: string) => {
    talk.edit(chat, { text: [base.current, words].filter(Boolean).join(' ').slice(0, MAX_TEXT) });
  }, [talk, chat]);
  const voice = useDictation(heard);
  const spoken = useSpokenChat({ send: useCallback((text: string) => talk.say(chat, text), [talk, chat]), busy, answer });
  const canTalk = canDictate() && canSpeak();

  const over = c.text.trim().length - MAX_TEXT;
  const ready = !!c.text.trim() && over <= 0 && !blocked && !busy;
  const send = () => {
    if (!ready || !input.current) return;
    voice.stop();
    voice.clear();
    stopSpeaking();
    const landed = c.files.some((f) => f.state === 'reading') ? undefined : prepare(input.current);
    talk.send(chat, landed);
    input.current.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    } else if (e.key === 'Escape' && voice.listening) voice.stop();
  };
  const onPaste = (e: ClipboardEvent) => {
    // A table copied from Excel brings a picture of itself along: the text is what was meant.
    const files = [...e.clipboardData.files];
    if (!files.length || e.clipboardData.getData('text/plain')) return;
    e.preventDefault();
    attach(files);
  };
  const toKind = (to: number) => {
    const all = [...document.querySelectorAll<HTMLElement>('.ag-kinds [role^=menuitem]')];
    all[(to + all.length) % all.length]?.focus();
  };
  const toPlus = () => plus.current?.querySelector('button')?.focus();
  const closeKinds = () => {
    setKinds(false);
    setModes(false);
    toPlus();
  };
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^=menuitem]')];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key];
    if (to !== undefined) { e.preventDefault(); toKind(to); } else if (e.key === 'Tab') { e.preventDefault(); closeKinds(); }
  };
  const choose = (value: Mode) => {
    closeKinds();
    if (value !== mode) setMode.mutate(value, { onError: () => toast({ text: 'That did not change. Try again.' }) });
  };

  const line = c.waiting ? 'Sending when your files are read' : over > 0 ? `${over} ${over === 1 ? 'character' : 'characters'} too long` : c.note ?? voice.line;
  return (
    <form className="ag-composer" aria-label="Message" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <div className={`ag-box${voice.listening ? ' ag-listening' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); input.current?.focus(); } }}>
        {(c.files.length > 0 || c.research || mode === 'ask') && (
          <ul className="ag-files" aria-label="With this message">
            {mode === 'ask' && (
              <li className="ag-mode ag-ask">
                <button type="button" aria-haspopup="menu" aria-label="Ask: I make and change nothing. Change how much I do myself" onClick={() => setModes(true)}>
                  Ask<AgentIcon name="down" size={14} />
                </button>
              </li>
            )}
            {c.research && (
              <li className="ag-mode"><AgentIcon name="globe" size={16} /><span>Research the web</span>
                <button type="button" className="hib" aria-label="Turn off web research" title="Turn off" onClick={() => talk.edit(chat, { research: false })}><AgentIcon name="close" size={15} /></button>
              </li>
            )}
            {c.files.map((f) => <FileChip key={f.key} f={f} onRemove={() => talk.detach(chat, f.key)} />)}
          </ul>
        )}
        {spoken.mode !== 'off' ? (
          <div className="ag-line ag-spoken">
            <span className={`ag-wave ag-is-${spoken.mode}`} aria-hidden="true"><i /><i /><i /><i /><i /></span>
            <p role="status">{spoken.mode === 'listening' ? spoken.heard || 'Listening' : spoken.mode === 'thinking' ? 'Working on it' : 'Speaking'}</p>
            <button type="button" className="ag-send on" aria-label="End the spoken conversation" title="End" onClick={spoken.end}><AgentIcon name="close" size={17} stroke={2.2} /></button>
          </div>
        ) : <div className="ag-line">
          <div ref={plus} className="ag-plus">
            <MenuButton label="Add" className="hib" align="start" wide disabled={blocked} items={[
              { label: 'Attach files', note: 'PDF, Word, Excel, PowerPoint, CSV or text', icon: 'attach', off: filled(c.files) >= MAX_FILES, run: () => picker.current?.click() },
              { label: 'Research the web', note: 'Reads several sources and names them', icon: 'globe', checked: c.research, run: () => { talk.edit(chat, { research: !c.research }); input.current?.focus(); } },
              { label: 'Make a document', note: 'A brief, a deck, a register and more', icon: 'documents', line: true, run: () => setKinds(true) },
              { label: 'Schedule a brief', note: 'A new version when you want it', icon: 'calendar', run: () => write(...SCHEDULE) },
              { label: 'How much I do myself', note: MODES.find((m) => m.value === mode)!.label, icon: 'approve', line: true, run: () => setModes(true) },
            ]}><AgentIcon name="plus" size={20} /><span className="vh">Add</span></MenuButton>
          </div>
          <textarea ref={input} rows={1} value={c.text} aria-label="Message RiskPredict" placeholder={voice.listening ? 'Listening' : c.files.length ? 'Ask about your file' : 'Message RiskPredict'}
            readOnly={blocked} enterKeyHint="send" autoComplete="off" onKeyDown={onKey} onPaste={onPaste}
            onChange={(e) => { base.current = e.target.value; talk.edit(chat, { text: e.target.value }); voice.clear(); }} />
          {canDictate() && !blocked && (
            <button type="button" className={`hib ag-mic${voice.listening ? ' ag-on' : ''}`} aria-pressed={voice.listening} aria-label={voice.listening ? 'Stop dictation' : 'Dictate'} title={voice.listening ? 'Stop dictation' : 'Dictate'}
              onClick={() => {
                if (voice.listening) return voice.stop();
                base.current = c.text.trimEnd();
                stopSpeaking();
                voice.start();
              }}>
              {voice.listening ? <span className="ag-hear" aria-hidden="true"><i /><i /><i /></span> : <AgentIcon name="mic" size={19} />}
            </button>
          )}
          {/* Two keys, so React does not turn the pressed Stop button into Send while the click is still going on. */}
          {busy ? <button key="stop" type="button" className="ag-send on" aria-label="Stop" title="Stop" onClick={() => talk.stop(chat)}><i className="ag-square" /></button>
            : canTalk && !blocked && !c.text.trim() && !c.files.length && !voice.listening ? (
              <button key="talk" type="button" className="ag-send on" aria-label="Talk with RiskPredict" title="Talk" onClick={spoken.start}><AgentIcon name="wave" size={19} stroke={2} /></button>
            ) : <button key="send" type="submit" className={`ag-send${ready ? ' on' : ''}`} aria-label="Send" title="Send" disabled={!ready}>{c.waiting ? <span className="gc-spin" /> : <AgentIcon name="up" size={18} stroke={2.1} />}</button>}
        </div>}
      </div>
      <p className="ag-under" role="status">{line ?? spoken.line ?? (voice.listening ? 'Listening. Press Esc when you are done.' : '')}</p>
      <input ref={picker} type="file" multiple hidden accept={FILE_TYPES.map((t) => `.${t}`).join(',')} tabIndex={-1}
        onChange={(e) => { attach([...(e.target.files ?? [])]); e.target.value = ''; input.current?.focus(); }} />
      {kinds && (
        <Popover anchor={plus.current} onClose={closeKinds} width={372} onPlaced={() => toKind(0)}>
          <div role="menu" aria-label="Make a document" className="ak-menu wide ag-kinds" onKeyDown={onMenuKey}>
            {KINDS.map((k) => (
              <button key={k} type="button" role="menuitem" tabIndex={-1} className="ak-mi" onClick={() => { setKinds(false); write(`Make ${aKind(k)}`); }}>
                <AgentIcon name={k} size={20} /><span className="tx"><b>{KIND_NAME[k]}</b><small>{ABOUT[k]}</small></span>
              </button>
            ))}
          </div>
        </Popover>
      )}
      {modes && (
        <Popover anchor={plus.current} onClose={closeKinds} width={372} onPlaced={() => toKind(MODES.findIndex((m) => m.value === mode))}>
          <div role="menu" aria-label="How much I do myself" className="ak-menu wide ag-kinds" onKeyDown={onMenuKey}>
            {MODES.map((m) => (
              <button key={m.value} type="button" role="menuitemradio" aria-checked={m.value === mode} tabIndex={-1} className="ak-mi" onClick={() => choose(m.value)}>
                <span className="mi-tx"><b>{m.label}</b><small>{m.about}</small></span>
                {m.value === mode && <AgentIcon name="check" size={16} stroke={2} />}
              </button>
            ))}
          </div>
        </Popover>
      )}
    </form>
  );
}
